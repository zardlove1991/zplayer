/**
 * 粒子场景协调器：全页粒子场景的注册表与预算闸门
 *
 * 设计约束（与落地页粒子化方案一致）：
 *   - 每屏最多一个「主舞台」场景 + 若干氛围场景；
 *   - WebGL context 是稀缺资源（浏览器上限约 16 个），全页活跃 context ≤ 4；
 *   - 超预算时按注册顺序挂起最早的「氛围」场景（主舞台永不被挤掉），
 *     被挂起场景回到预算内时按 LRU 恢复。
 *
 * 场景只需实现 pause/resume（GPU 引擎即 setPaused），生命周期（进出视口、
 * 页面隐藏、reduced-motion）由各场景自管；协调器只管「同时在跑的太多」。
 */

export interface ParticleScene {
  id: string;
  /** primary = 主舞台（如粒子形变区块），ambient = 氛围层（如 Hero 萤火） */
  weight: 'primary' | 'ambient';
  pause(): void;
  resume(): void;
}

const MAX_ACTIVE = 4;

interface Entry extends ParticleScene {
  pausedByManager: boolean;
  running: boolean;
}

const entries = new Map<string, Entry>();

function activeEntries(): Entry[] {
  return [...entries.values()].filter((e) => e.running);
}

function reconcile(): void {
  const active = activeEntries();
  let overflow = active.length - MAX_ACTIVE;
  if (overflow <= 0) return;
  // 先挤氛围场景（先注册的先被挤），主舞台最后才动
  for (const weight of ['ambient', 'primary'] as const) {
    for (const entry of active) {
      if (overflow <= 0) break;
      if (entry.weight !== weight || entry.pausedByManager) continue;
      entry.pause();
      entry.pausedByManager = true;
      entry.running = false;
      overflow -= 1;
    }
  }
}

export function registerParticleScene(scene: ParticleScene): () => void {
  const entry: Entry = { ...scene, pausedByManager: false, running: true };
  entries.set(scene.id, entry);
  reconcile();

  return () => {
    const wasManaged = entry.pausedByManager;
    entries.delete(scene.id);
    if (wasManaged) {
      // 腾出额度后按 LRU 恢复一个被挂起的氛围场景
      const candidate = [...entries.values()].reverse().find((e) => e.pausedByManager);
      if (candidate) {
        candidate.pausedByManager = false;
        candidate.running = true;
        candidate.resume();
      }
    }
  };
}

/** 恢复一个被管理器挂起的场景（场景回到视口时调用） */
export function requestSceneResume(id: string): void {
  const entry = entries.get(id);
  if (entry?.pausedByManager) {
    entry.pausedByManager = false;
    entry.running = true;
    entry.resume();
    reconcile();
  }
}
