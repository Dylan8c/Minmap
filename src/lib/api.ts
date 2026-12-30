import { invoke } from '@tauri-apps/api/core'
import type { Draft, LegacyFolderInfo, MapDoc, McpCallLog, McpInfo, McpSettings, RecentItem, SaveResult, SnapshotData, SnapshotMeta, SnapshotPayload, SnapshotSettings, UpdateInfo, VersionList, XmindOpenResult } from '../types'

interface OpenedFile {
  path: string
  name: string
  doc: MapDoc
}

interface SavedInfo {
  path: string
  name: string
}

/** 与 Electron 版保持一致的 window.api 语义，底层全部走 Tauri invoke（Rust 解析/序列化/ZIP） */
export const api: Window['api'] = {
  async openXmindDialog(): Promise<XmindOpenResult | null> {
    try {
      const res = await invoke<OpenedFile | null>('open_xmind_dialog')
      if (!res) return null
      return { ok: true, path: res.path, name: res.name, doc: res.doc }
    } catch (err) {
      return { ok: false, error: String(err) }
    }
  },

  async openXmindPath(filePath: string): Promise<XmindOpenResult> {
    try {
      const res = await invoke<OpenedFile>('open_xmind_path', { path: filePath })
      return { ok: true, path: res.path, name: res.name, doc: res.doc }
    } catch (err) {
      return { ok: false, error: String(err) }
    }
  },

  async saveXmind(args): Promise<SaveResult> {
    try {
      const res = await invoke<SavedInfo | null>('save_xmind', {
        path: args.path ?? null,
        name: args.name ?? null,
        doc: args.doc,
        saveAs: !!args.saveAs,
      })
      if (!res) return { ok: false, canceled: true }
      return { ok: true, path: res.path, name: res.name }
    } catch (err) {
      return { ok: false, error: String(err) }
    }
  },

  async exportPng(dataUrl: string, suggestedName?: string) {
    try {
      const outPath = await invoke<string | null>('export_png', {
        dataUrl,
        suggestedName: suggestedName ?? null,
      })
      if (!outPath) return { ok: false, canceled: true }
      return { ok: true, path: outPath }
    } catch (err) {
      return { ok: false, error: String(err) }
    }
  },

  async exportFile(args) {
    try {
      const outPath = await invoke<string | null>('export_file', {
        base64Data: args.base64,
        suggestedName: args.name,
        ext: args.ext,
        filterLabel: args.filterLabel,
      })
      if (!outPath) return { ok: false, canceled: true }
      return { ok: true, path: outPath }
    } catch (err) {
      return { ok: false, error: String(err) }
    }
  },

  async importTextDialog() {
    try {
      return await invoke<{ path: string; name: string; content: string } | null>('import_text_dialog')
    } catch (err) {
      window.alert(String(err))
      return null
    }
  },

  async pickImageDialog() {
    try {
      const res = await invoke<{ dataUrl: string; name: string } | null>('pick_image_dialog')
      if (!res) return { ok: false, canceled: true }
      return { ok: true, dataUrl: res.dataUrl, name: res.name }
    } catch (err) {
      return { ok: false, error: String(err) }
    }
  },

  async readImageFile(filePath: string) {
    try {
      const res = await invoke<{ dataUrl: string; name: string }>('read_image_file', { path: filePath })
      return { ok: true, dataUrl: res.dataUrl, name: res.name }
    } catch (err) {
      return { ok: false, error: String(err) }
    }
  },

  async recentList(): Promise<RecentItem[]> {
    try {
      return await invoke<RecentItem[]>('recent_list')
    } catch {
      return []
    }
  },

  async recentRemove(filePath: string): Promise<RecentItem[]> {
    try {
      return await invoke<RecentItem[]>('recent_remove', { path: filePath })
    } catch {
      return []
    }
  },

  async draftGet(): Promise<Draft | null> {
    try {
      return await invoke<Draft | null>('draft_get')
    } catch {
      return null
    }
  },

  async draftSave(draft): Promise<boolean> {
    try {
      await invoke('draft_save', { draft })
      return true
    } catch {
      return false
    }
  },

  async assetsList(): Promise<string[]> {
    try {
      return await invoke<string[]>('assets_list')
    } catch {
      return []
    }
  },

  async snapshotSave(payload): Promise<SnapshotMeta | null> {
    try {
      return await invoke<SnapshotMeta>('snapshot_save', { payload })
    } catch {
      return null
    }
  },

  async snapshotList(): Promise<SnapshotMeta[]> {
    try {
      return await invoke<SnapshotMeta[]>('snapshot_list')
    } catch {
      return []
    }
  },

  async snapshotGet(id: string): Promise<SnapshotData | null> {
    try {
      return await invoke<SnapshotData>('snapshot_get', { id })
    } catch {
      return null
    }
  },

  async snapshotSettings(): Promise<SnapshotSettings | null> {
    try {
      return await invoke<SnapshotSettings>('snapshot_settings')
    } catch {
      return null
    }
  },

  async snapshotChooseDir(): Promise<SnapshotSettings | null> {
    try {
      return await invoke<SnapshotSettings | null>('snapshot_choose_dir')
    } catch {
      return null
    }
  },

  async snapshotResetDir(): Promise<SnapshotSettings | null> {
    try {
      return await invoke<SnapshotSettings>('snapshot_reset_dir')
    } catch {
      return null
    }
  },

  async snapshotClear(): Promise<number> {
    return await invoke<number>('snapshot_clear')
  },

  async takeLaunchFile(): Promise<string | null> {
    try {
      return await invoke<string | null>('take_launch_file')
    } catch {
      return null
    }
  },

  async openUrl(url: string): Promise<boolean> {
    try {
      await invoke('open_url', { url })
      return true
    } catch (err) {
      window.alert(String(err))
      return false
    }
  },

  async checkUpdate(): Promise<UpdateInfo> {
    try {
      return await invoke<UpdateInfo>('check_update')
    } catch (err) {
      return {
        available: false,
        currentVersion: '',
        version: '',
        name: '',
        notes: '',
        downloadUrl: null,
        assetName: null,
        size: 0,
        publishedAt: '',
        error: String(err),
      }
    }
  },

  async legacyFolderInfo(): Promise<LegacyFolderInfo | null> {
    try {
      return await invoke<LegacyFolderInfo | null>('legacy_folder_info')
    } catch {
      return null
    }
  },

  async migrateLegacyFolder(): Promise<void> {
    await invoke('migrate_legacy_folder')
  },

  async listVersions(): Promise<VersionList> {
    try {
      return await invoke<VersionList>('list_versions')
    } catch (err) {
      return {
        currentVersion: '',
        releases: [],
        offlineCheck: false,
        error: String(err),
      }
    }
  },

  async installVersion(version: string): Promise<void> {
    await invoke('install_version', { version })
  },

  async installUpdate(url: string, version: string): Promise<void> {
    await invoke('install_update', { url, version })
  },

  async quitApp(): Promise<void> {
    await invoke('quit_app')
  },

  async clipboardReadText(): Promise<string> {
    try {
      return await invoke<string>('clipboard_read_text')
    } catch {
      return ''
    }
  },

  async clipboardWriteText(text: string): Promise<void> {
    try {
      await invoke('clipboard_write_text', { text })
    } catch {
      /* 系统剪贴板不可用时仅使用应用内剪贴板 */
    }
  },

  async clipboardReadImage(): Promise<string | null> {
    try {
      const res = await invoke<string | null>('clipboard_read_image')
      return res && res.startsWith('data:image/') ? res : null
    } catch {
      return null
    }
  },

  async mcpInfo(): Promise<McpInfo> {
    try {
      return await invoke<McpInfo>('mcp_info')
    } catch {
      return { command: '', args: ['--mcp'], configJson: '', dataDir: '', version: '' }
    }
  },

  async mcpGetSettings(): Promise<McpSettings> {
    try {
      return await invoke<McpSettings>('mcp_get_settings')
    } catch {
      return { allowWrite: false }
    }
  },

  async mcpSetSettings(allowWrite: boolean): Promise<McpSettings> {
    try {
      return await invoke<McpSettings>('mcp_set_settings', { allowWrite })
    } catch {
      return { allowWrite }
    }
  },

  async mcpCallLog(): Promise<McpCallLog[]> {
    try {
      return await invoke<McpCallLog[]>('mcp_call_log')
    } catch {
      return []
    }
  },

  async mcpClearCallLog(): Promise<number> {
    return await invoke<number>('mcp_clear_call_log')
  },

  async mcpRespond(id: string, ok: boolean, text: string | null, error: string | null): Promise<void> {
    try {
      await invoke('mcp_respond', { id, ok, text, error })
    } catch {
      /* 超时或窗口已关闭时忽略 */
    }
  },
}
