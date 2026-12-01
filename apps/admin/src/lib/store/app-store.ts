"use client"

import { create } from "zustand"

interface AppState {
  /** 生图模型是否已配置（image_config 生效项且有密钥）；null 表示尚未加载。 */
  imageGenConfigured: boolean | null
  /** 全局能力是否已加载完成。 */
  capabilitiesLoaded: boolean
  setImageGenConfigured: (value: boolean) => void
  /** 从配置接口加载全局能力标记。 */
  loadCapabilities: () => Promise<void>
}

async function readConfigured(url: string): Promise<boolean | null> {
  try {
    const res = await fetch(url)
    const data = (await res.json()) as { configured?: boolean }
    return data.configured ?? false
  } catch {
    return null
  }
}

export const useAppStore = create<AppState>((set) => ({
  imageGenConfigured: null,
  capabilitiesLoaded: false,
  setImageGenConfigured: (value) => set({ imageGenConfigured: value }),
  loadCapabilities: async () => {
    const image = await readConfigured("/api/image-config")
    set({ imageGenConfigured: image, capabilitiesLoaded: true })
  },
}))
