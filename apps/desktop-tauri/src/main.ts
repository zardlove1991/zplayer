import { invoke } from '@tauri-apps/api/core'
import Hls from 'hls.js'
import flvjs from 'flv.js'

interface ProbeHttpOutput { status: number, headers: Record<string, string>, body: string }

const app = document.querySelector<HTMLDivElement>('#app')!
app.innerHTML = `
  <h1>Tauri P0 Probe</h1>
  <label>API URL <input id="api-url" size="80" value="https://example.com/"></label>
  <label>Headers（每行 Name: Value）<textarea id="headers" rows="4" cols="80"></textarea></label>
  <button id="api-run">Rust HTTP 请求</button><pre id="api-result"></pre>
  <label>远程媒体 URL <input id="media-url" size="80"></label>
  <button id="hls-run">HLS</button><button id="flv-run">FLV</button><button id="mp4-run">MP4</button>
  <button id="local-run">本地 Range MP4</button><button id="stop">停止</button>
  <video id="video" controls muted style="display:block;width:800px;max-width:100%;height:360px;background:#111"></video>
  <pre id="media-result"></pre>
  <button id="storage-write">写入时间戳</button><button id="storage-read">读取</button><pre id="storage-result"></pre>
`

const video = document.querySelector<HTMLVideoElement>('#video')!
const mediaResult = document.querySelector<HTMLPreElement>('#media-result')!
let hls: Hls | null = null
let flv: flvjs.Player | null = null

function stopMedia() {
  hls?.destroy(); hls = null
  flv?.destroy(); flv = null
  video.pause(); video.removeAttribute('src'); video.load()
}

function showMedia(message: string) { mediaResult.textContent = message }
video.addEventListener('loadedmetadata', () => showMedia(`loadedmetadata duration=${video.duration}`))
video.addEventListener('error', () => showMedia(`video error code=${video.error?.code}`))

document.querySelector('#stop')!.addEventListener('click', stopMedia)
document.querySelector('#api-run')!.addEventListener('click', async () => {
  const headers: Record<string, string> = {}
  for (const line of document.querySelector<HTMLTextAreaElement>('#headers')!.value.split('\n')) {
    const index = line.indexOf(':')
    if (index > 0) headers[line.slice(0, index).trim()] = line.slice(index + 1).trim()
  }
  try {
    const result = await invoke<ProbeHttpOutput>('probe_http', { input: {
      url: document.querySelector<HTMLInputElement>('#api-url')!.value,
      method: 'GET', headers,
    } })
    document.querySelector('#api-result')!.textContent = JSON.stringify(result, null, 2)
  } catch (error) {
    document.querySelector('#api-result')!.textContent = String(error)
  }
})

document.querySelector('#hls-run')!.addEventListener('click', () => {
  stopMedia()
  const url = document.querySelector<HTMLInputElement>('#media-url')!.value
  if (Hls.isSupported()) {
    hls = new Hls()
    hls.on(Hls.Events.ERROR, (_event, data) => showMedia(JSON.stringify(data)))
    hls.loadSource(url); hls.attachMedia(video)
  } else {
    video.src = url
  }
  void video.play().catch(error => showMedia(String(error)))
})

document.querySelector('#flv-run')!.addEventListener('click', () => {
  stopMedia()
  if (!flvjs.isSupported()) { showMedia('FLV MSE unsupported'); return }
  flv = flvjs.createPlayer({ type: 'flv', url: document.querySelector<HTMLInputElement>('#media-url')!.value })
  flv.on(flvjs.Events.ERROR, error => showMedia(String(error)))
  flv.attachMediaElement(video); flv.load()
  void video.play().catch(error => showMedia(String(error)))
})

document.querySelector('#mp4-run')!.addEventListener('click', () => {
  stopMedia(); video.src = document.querySelector<HTMLInputElement>('#media-url')!.value
  void video.play().catch(error => showMedia(String(error)))
})

document.querySelector('#local-run')!.addEventListener('click', () => {
  stopMedia()
  const base = navigator.userAgent.includes('Windows') ? 'http://zplayerprobe.localhost' : 'zplayerprobe://localhost'
  video.src = `${base}/media`
  void video.play().catch(error => showMedia(String(error)))
})

document.querySelector('#storage-write')!.addEventListener('click', () => {
  localStorage.setItem('tauri-p0-probe', String(Date.now()))
  document.querySelector('#storage-result')!.textContent = 'written'
})
document.querySelector('#storage-read')!.addEventListener('click', () => {
  document.querySelector('#storage-result')!.textContent = localStorage.getItem('tauri-p0-probe') || 'missing'
})
