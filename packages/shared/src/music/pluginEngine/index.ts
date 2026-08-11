/**
 * Music Plugin Engine — public API exports.
 */

export { mountPlugin, mountPluginSync, sha256, type MountedPlugin, type PluginSandboxOptions } from './sandbox'
export { createAxiosShim, type AxiosInstance, type AxiosRequestConfig, type AxiosResponse } from './axiosShim'
export { MusicFreeAdapter } from './MusicFreeAdapter'
export { useMusicPluginStore, type StoredPlugin, type PluginMeta } from './pluginStore'
export { resetFactory } from '../adapters/factory'
