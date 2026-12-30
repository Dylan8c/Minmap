//! 系统剪贴板读写（Windows 原生 API，macOS 使用 pbcopy / pbpaste），替代 WebView 的
//! navigator.clipboard，避免应用内复制粘贴节点时弹出浏览器剪贴板权限询问。

#[cfg(windows)]
mod imp {
    use std::ffi::c_void;
    use std::ptr::{copy_nonoverlapping, null_mut};
    use std::slice::from_raw_parts;
    use std::thread::sleep;
    use std::time::Duration;

    const CF_UNICODETEXT: u32 = 13;
    const GMEM_MOVEABLE: u32 = 0x0002;

    #[link(name = "user32")]
    extern "system" {
        fn OpenClipboard(hwnd: *mut c_void) -> i32;
        fn CloseClipboard() -> i32;
        fn EmptyClipboard() -> i32;
        fn GetClipboardData(format: u32) -> *mut c_void;
        fn SetClipboardData(format: u32, mem: *mut c_void) -> *mut c_void;
        fn IsClipboardFormatAvailable(format: u32) -> i32;
    }

    #[link(name = "kernel32")]
    extern "system" {
        fn GlobalLock(mem: *mut c_void) -> *mut c_void;
        fn GlobalUnlock(mem: *mut c_void) -> i32;
        fn GlobalAlloc(flags: u32, bytes: usize) -> *mut c_void;
        fn GlobalFree(mem: *mut c_void) -> *mut c_void;
        fn GlobalSize(mem: *mut c_void) -> usize;
    }

    fn open_with_retry() -> Result<(), String> {
        for _ in 0..8 {
            // SAFETY: HWND 传空表示由当前任务占用剪贴板
            if unsafe { OpenClipboard(null_mut()) } != 0 {
                return Ok(());
            }
            sleep(Duration::from_millis(25));
        }
        Err("无法打开系统剪贴板（可能被其他程序占用）".to_string())
    }

    pub fn read_text() -> Result<String, String> {
        open_with_retry()?;
        let result: Result<String, String> = (|| {
            // SAFETY: 剪贴板已打开，格式查询与句柄获取均为只读
            if unsafe { IsClipboardFormatAvailable(CF_UNICODETEXT) } == 0 {
                return Ok(String::new());
            }
            let handle = unsafe { GetClipboardData(CF_UNICODETEXT) };
            if handle.is_null() {
                return Ok(String::new());
            }
            let size = unsafe { GlobalSize(handle) };
            if size < 2 {
                return Ok(String::new());
            }
            let ptr = unsafe { GlobalLock(handle) } as *const u16;
            if ptr.is_null() {
                return Err("读取系统剪贴板失败".to_string());
            }
            // SAFETY: GlobalLock 返回的大小至少为 GlobalSize，按 u16 读取直到 NUL 或末尾
            let words = unsafe { from_raw_parts(ptr, size / 2) };
            let end = words.iter().position(|&w| w == 0).unwrap_or(words.len());
            let text = String::from_utf16_lossy(&words[..end]);
            unsafe { GlobalUnlock(handle) };
            Ok(text)
        })();
        // SAFETY: 与 OpenClipboard 配对关闭
        unsafe { CloseClipboard() };
        result
    }

    pub fn write_text(text: &str) -> Result<(), String> {
        let wide: Vec<u16> = text.encode_utf16().chain(std::iter::once(0)).collect();
        let bytes = wide.len() * 2;
        // SAFETY: 申请可移动全局内存，随后把 UTF-16 数据拷贝进去
        let mem = unsafe { GlobalAlloc(GMEM_MOVEABLE, bytes) };
        if mem.is_null() {
            return Err("分配剪贴板内存失败".to_string());
        }
        unsafe {
            let dst = GlobalLock(mem) as *mut u8;
            if dst.is_null() {
                GlobalFree(mem);
                return Err("锁定剪贴板内存失败".to_string());
            }
            copy_nonoverlapping(wide.as_ptr() as *const u8, dst, bytes);
            GlobalUnlock(mem);
        }
        open_with_retry().map_err(|e| {
            unsafe { GlobalFree(mem) };
            e
        })?;
        let ok = unsafe {
            EmptyClipboard();
            let res = SetClipboardData(CF_UNICODETEXT, mem);
            CloseClipboard();
            !res.is_null()
        };
        if !ok {
            // SetClipboardData 失败时内存所有权仍归我们，需要释放
            unsafe { GlobalFree(mem) };
            return Err("写入系统剪贴板失败".to_string());
        }
        // SetClipboardData 成功后内存所有权已移交系统剪贴板，由系统负责释放，
        // 此处绝对不能调用 GlobalFree，否则会造成悬空指针/双重释放。
        Ok(())
    }

    pub fn read_image() -> Result<Option<String>, String> {
        use std::os::windows::process::CommandExt;
        use std::process::Command;

        const CREATE_NO_WINDOW: u32 = 0x08000000;
        let ps = r#"
Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing
$max = 8 * 1024 * 1024
$files = [System.Windows.Forms.Clipboard]::GetFileDropList()
if ($files -and $files.Count -gt 0) {
  $p = $files[0]
  if ($p -match '\.(png|jpe?g|gif|webp)$' -and (Test-Path -LiteralPath $p)) {
    $fi = Get-Item -LiteralPath $p
    if ($fi.Length -gt 0 -and $fi.Length -le $max) {
      $ext = $fi.Extension.ToLowerInvariant().TrimStart('.')
      $mime = switch ($ext) { 'png' { 'image/png' } 'gif' { 'image/gif' } 'webp' { 'image/webp' } default { 'image/jpeg' } }
      $b64 = [Convert]::ToBase64String([System.IO.File]::ReadAllBytes($p))
      Write-Output ("data:" + $mime + ";base64," + $b64)
    }
  }
  exit 0
}
if ([System.Windows.Forms.Clipboard]::ContainsImage()) {
  $img = [System.Windows.Forms.Clipboard]::GetImage()
  if ($img) {
    $ms = New-Object System.IO.MemoryStream
    $img.Save($ms, [System.Drawing.Imaging.ImageFormat]::Png)
    $bytes = $ms.ToArray()
    $ms.Dispose()
    $img.Dispose()
    if ($bytes.Length -gt 0 -and $bytes.Length -le $max) {
      Write-Output ("data:image/png;base64," + [Convert]::ToBase64String($bytes))
    }
  }
}
"#;
        let output = Command::new("powershell")
            .args(["-NoProfile", "-NonInteractive", "-STA", "-Command", ps])
            .creation_flags(CREATE_NO_WINDOW)
            .output()
            .map_err(|e| format!("读取 Windows 剪贴板图片失败：{e}"))?;
        if !output.status.success() {
            return Ok(None);
        }
        let text = String::from_utf8_lossy(&output.stdout).trim().to_string();
        if text.starts_with("data:image/") {
            Ok(Some(text))
        } else {
            Ok(None)
        }
    }
}

#[cfg(target_os = "macos")]
mod imp {
    use std::io::Write;
    use std::process::{Command, Stdio};

    pub fn read_text() -> Result<String, String> {
        let output = Command::new("pbpaste")
            .output()
            .map_err(|e| format!("调用 pbpaste 失败：{e}"))?;
        if !output.status.success() {
            return Err("读取 macOS 剪贴板失败".to_string());
        }
        Ok(String::from_utf8_lossy(&output.stdout).into_owned())
    }

    pub fn write_text(text: &str) -> Result<(), String> {
        let mut child = Command::new("pbcopy")
            .stdin(Stdio::piped())
            .spawn()
            .map_err(|e| format!("调用 pbcopy 失败：{e}"))?;
        if let Some(mut stdin) = child.stdin.take() {
            stdin
                .write_all(text.as_bytes())
                .map_err(|e| format!("写入 macOS 剪贴板失败：{e}"))?;
        }
        let status = child
            .wait()
            .map_err(|e| format!("等待 pbcopy 结束失败：{e}"))?;
        if status.success() {
            Ok(())
        } else {
            Err("写入 macOS 剪贴板失败".to_string())
        }
    }

    pub fn read_image() -> Result<Option<String>, String> {
        let jxa = r#"
ObjC.import('AppKit');
ObjC.import('Foundation');
var pb = $.NSPasteboard.generalPasteboard;
var MAX = 8 * 1024 * 1024;
function emit(mime, nsData) {
  if (!nsData || nsData.isNil()) return '';
  var len = Number(nsData.length);
  if (len <= 0 || len > MAX) return '';
  var b64 = ObjC.unwrap(nsData.base64EncodedStringWithOptions(0));
  return b64 ? ('data:' + mime + ';base64,' + b64) : '';
}
var out = '';
var hasFileUrl = false;
var rawUrl = pb.stringForType('public.file-url');
if (rawUrl && !rawUrl.isNil()) {
  hasFileUrl = true;
  var u = $.NSURL.URLWithString(rawUrl);
  var p = (u && !u.isNil()) ? ObjC.unwrap(u.path) : '';
  if (p) {
    var m = /\.(png|jpe?g|gif|webp)$/i.exec(p);
    if (m) {
      var ext = m[1].toLowerCase();
      var mime = ext === 'png' ? 'image/png' : ext === 'gif' ? 'image/gif' : ext === 'webp' ? 'image/webp' : 'image/jpeg';
      out = emit(mime, $.NSData.dataWithContentsOfFile(p));
    }
  }
}
if (!out && !hasFileUrl) {
  var direct = [
    ['public.png', 'image/png'],
    ['public.jpeg', 'image/jpeg'],
    ['com.compuserve.gif', 'image/gif'],
    ['org.webmproject.webp', 'image/webp'],
  ];
  for (var i = 0; i < direct.length; i++) {
    var d = pb.dataForType(direct[i][0]);
    if (d && !d.isNil() && Number(d.length) > 0) {
      out = emit(direct[i][1], d);
      if (out) break;
    }
  }
  if (!out) {
    var tiff = pb.dataForType('public.tiff');
    if (tiff && !tiff.isNil() && Number(tiff.length) > 0) {
      var rep = $.NSBitmapImageRep.imageRepWithData(tiff);
      if (rep && !rep.isNil()) {
        var png = rep.representationUsingTypeProperties($.NSBitmapImageFileTypePNG, $());
        out = emit('image/png', png);
      }
    }
  }
}
out;
"#;
        let output = Command::new("osascript")
            .args(["-l", "JavaScript", "-e", jxa])
            .output()
            .map_err(|e| format!("调用 osascript 读取剪贴板图片失败：{e}"))?;
        if !output.status.success() {
            return Ok(None);
        }
        let text = String::from_utf8_lossy(&output.stdout).trim().to_string();
        if text.starts_with("data:image/") {
            Ok(Some(text))
        } else {
            Ok(None)
        }
    }
}

#[cfg(not(any(windows, target_os = "macos")))]
mod imp {
    pub fn read_text() -> Result<String, String> {
        Err("当前系统暂不支持原生剪贴板读写".to_string())
    }
    pub fn write_text(_text: &str) -> Result<(), String> {
        Err("当前系统暂不支持原生剪贴板读写".to_string())
    }
    pub fn read_image() -> Result<Option<String>, String> {
        Ok(None)
    }
}

pub use imp::{read_image, read_text, write_text};
