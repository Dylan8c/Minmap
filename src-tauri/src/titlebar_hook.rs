//! Windows 标题栏左上角图标点击拦截。
//!
//! 保留原生窗口装饰（系统标题栏、最小化/最大化/关闭、拖动），
//! 仅吞掉点击左上角图标触发的系统菜单消息。

#[cfg(target_os = "windows")]
mod imp {
    use std::sync::atomic::{AtomicIsize, Ordering};

    type Hwnd = isize;
    type LParam = isize;
    type WParam = usize;
    type LResult = isize;
    type WindowProc = unsafe extern "system" fn(Hwnd, u32, WParam, LParam) -> LResult;

    const GWLP_WNDPROC: i32 = -4;
    const WM_NCLBUTTONDOWN: u32 = 0x00A1;
    const WM_NCRBUTTONDOWN: u32 = 0x00A4;
    const WM_NCRBUTTONUP: u32 = 0x00A5;
    const HTSYSMENU: usize = 3;

    static OLD_PROC: AtomicIsize = AtomicIsize::new(0);

    #[link(name = "user32")]
    extern "system" {
        fn SetWindowLongPtrW(hwnd: Hwnd, index: i32, new_long: isize) -> isize;
        fn CallWindowProcW(
            proc_: isize,
            hwnd: Hwnd,
            msg: u32,
            wparam: WParam,
            lparam: LParam,
        ) -> LResult;
    }

    unsafe extern "system" fn hooked_proc(
        hwnd: Hwnd,
        msg: u32,
        wparam: WParam,
        lparam: LParam,
    ) -> LResult {
        // 点击标题栏左上角图标（命中测试为 HTSYSMENU）时直接吞掉，不弹系统菜单
        if wparam == HTSYSMENU
            && (msg == WM_NCLBUTTONDOWN || msg == WM_NCRBUTTONDOWN || msg == WM_NCRBUTTONUP)
        {
            return 0;
        }
        let old = OLD_PROC.load(Ordering::SeqCst);
        if old == 0 {
            return 0;
        }
        CallWindowProcW(old, hwnd, msg, wparam, lparam)
    }

    pub fn install(hwnd: isize) {
        if hwnd == 0 || OLD_PROC.load(Ordering::SeqCst) != 0 {
            return;
        }
        let old = unsafe { SetWindowLongPtrW(hwnd, GWLP_WNDPROC, hooked_proc as WindowProc as isize) };
        if old != 0 {
            OLD_PROC.store(old, Ordering::SeqCst);
        }
    }
}

#[cfg(target_os = "windows")]
pub use imp::install;

#[cfg(not(target_os = "windows"))]
pub fn install(_hwnd: isize) {}
