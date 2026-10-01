/**
 * 说话人分段（分声听书核心）：把一个段落切成「旁白 / 男 / 女 / 童」语音 run。
 *
 * 规则启发式（零依赖、离线、可单测），错判的代价只是声音不对，不丢内容：
 * 1. 引号定位对话：「」『』“”——引号内 = 对话，引号外 = 旁白；嵌套异型引号随外层。
 * 2. 说话人归属：引号前 ~24 字窗内找「X道/说/喊…」模式提取人名（提取不到再看
 *    引号后 ~12 字窗，覆盖「……」萧炎道 后置写法）；仍无则看窗内 他/她 代词。
 * 3. 性别/年龄：手动 overrides（角色名子串匹配，用户指定优先）→ 人名词表
 *    （姐妹嫂娘→女，爷叔哥兄→男，小童娃孩丫头→童）→ 代词 → unknown。
 * unknown 的音色由引擎解析：提取到了人名默认男声；没名字取旁白音色的对立声部，
 * 保证无标注对话（「什么？」「你说呢？」）至少与旁白可区分。
 */
import type { SpeakerKind } from './types'

export interface SpeakerRun {
  text: string
  kind: 'narration' | SpeakerKind | 'unknown'
  /** 归属到的角色名（overrides 命中键或词表提取名；诊断/unknown 解析用） */
  speaker?: string
}

/** 引号对（同型引号不嵌套，首闭即合；异型嵌套随外层 —— 中文小说通行写法） */
const QUOTE_PAIRS: Record<string, string> = {
  '「': '」',
  '『': '』',
  '“': '”',
}

/** 直引号降级：段内完全没有任何弯引号时才启用（部分书源清洗会把弯引号打成 "）。
 *  有弯引号的段落里直引号仍按普通字符处理，防止英文引语/英寸符号误判。 */
const STRAIGHT_QUOTE_PAIRS: Record<string, string> = { ...QUOTE_PAIRS, '"': '"' }

/** 后置归属窗的截断字符类（随直引号降级联动） */
const QUOTE_CUT_RE = /[「」『』“”]/
const QUOTE_CUT_RE_STRAIGHT = /[「」『』“”"]/

/** 对话动词 + 前置人名捕获：惰性捕获防「萧炎冷笑道」被拆成 人名「萧炎冷笑」+动词「道」；
 *  人名与动词间允许 ≤2 个标点（「萧炎点点头，道」）；长词在前防短词截胡 */
const VERB_NAME_RE = /([\u4e00-\u9fff]{1,6}?)[^一-鿿]{0,2}(?:说道|笑道|骂道|问道|答道|喊道|叫道|吼道|叹道|喝道|唱道|念道|回道|开口道|接口道|附和道|冷笑道|冷声道|沉声道|低声道|娇声道|朗声道|高声道|淡淡道|缓缓道|喃喃道|嘀咕|嘟囔|喃喃|急道|忙道|道|说|问|答|喊|叫|吼|叹|喝|念|劝|骂|讲)/g

/** 纯动词开头的引言（「说道：『…』」无人名形式） */
const VERB_ONLY_RE = /^(?:说道|笑道|骂道|问道|答道|喊道|叫道|吼道|叹道|喝道|唱道|念道|回道|开口道|接口道|附和道|冷笑道|冷声道|沉声道|低声道|娇声道|朗声道|高声道|淡淡道|缓缓道|喃喃道|嘀咕|嘟囔|喃喃|急道|忙道|道|说|问|答|喊|叫|吼|叹|喝|念|劝|骂|讲)[^一-鿿]/

/** 人名尾部的动作/修饰/连接/状语词（「萧炎点点头，道」「小丫头怯生生地问道」→ 剥到只剩名字） */
const NAME_TAIL_RE = /(?:淡淡|缓缓|微微|轻轻|忽然|突然|连忙|急忙|大声|小声|低声|高声|轻声|冷冷|笑着|接着|随即|顿时|连连|沉声|厉声|柔声|哑声|一笑|点点头|摇摇头|笑了笑|点头|摇头|摆手|咬牙|挑眉|耸肩|咧嘴|苦笑|冷笑|嗤笑|嘿嘿|哈哈|呵呵|怯生生|小心翼翼|慢悠悠|笑嘻嘻|乐呵呵|气呼呼|气冲冲|急匆匆|恭恭敬敬|毕恭毕敬|结结巴巴|吞吞吐吐|斩钉截铁|一本正经|郑重其事|不紧不慢|不慌不忙|漫不经心|若有所思|意味深长|无可奈何|地|却|还|都|再|而|便|就|又|才|亦|竟|笑|嗤|嘿)$/

/** 名字首部的虚词/介词（「一旁的萧战」「眼前的白发老者」→ 剥掉「的」「前的」） */
const NAME_HEAD_CHARS = '的了着又便就也才只和与跟同对向朝往从被让给在是把将还都再而亦前后左右中外里旁边'

const FEMALE_SUFFIXES = ['女', '姐', '妹', '嫂', '娘', '婆', '姨', '姑', '婶', '妈', '妃', '后', '姬', '母', '妇', '夫人', '小姐', '嬷', '丫头', '姑娘', '少女', '婶子', '婆婆', '奶奶', '姥姥', '丫鬟', '侍女', '妇人', '老妇', '大妈', '大姐', '妹子', '师姐', '师妹', '太后', '皇后', '公主', '娘娘', '母亲', '妈妈', '女子']
const MALE_SUFFIXES = ['男', '爷', '叔', '伯', '哥', '弟', '兄', '公', '翁', '爹', '爸', '舅', '先生', '公子', '少爷', '陛下', '王爷', '皇上', '太子', '汉子', '老头', '老汉', '老者', '老翁', '大叔', '叔叔', '伯伯', '师兄', '师弟', '师父', '师傅', '师叔', '师伯', '少年', '长老', '大汉', '老爷', '晚辈', '前辈', '父亲', '爸爸', '男子']
const CHILD_WORDS = ['小孩', '孩子', '孩童', '娃', '童', '小鬼', '奶', '幼', '稚', '豆丁', '丫头', '小妹', '小弟', '小家伙', '娃娃', '幼童', '孩提']

/** 纯名字的强女性尾字（武侠/玄幻命名惯例：薰儿/嫣然类）。保守清单，误判代价只是声音不对 */
const FEMALE_NAME_CHARS = ['儿', '嫣', '雪', '菲', '娜', '瑶', '馨', '妍', '蓉', '薇', '彤', '璃', '汐', '媛', '黛', '婷', '玲', '倩', '怡', '岚', '蝶', '蕾', '芝', '娥', '婉', '娴', '婧']

/** 自动性别学习时的停用名（动词捕获会捞到的高频非人名） */
const NAME_STOPWORDS = new Set(['他们', '她们', '它们', '自己', '大家', '众人', '对方', '两人', '二人', '三人', '几人', '此话', '声音', '心中', '脑海', '身旁', '面前', '身后', '口中', '脸上', '眼中', '时候', '突然', '顿时', '随即', '接着', '然后', '不过', '但是', '可是', '一声', '一句', '这般', '如此', '话音', '双手', '身子', '眼睛'])

/** 旁白窗内强童标记兜底（小孩喊道/小丫头怯生生地问道 等无名写法） */
const STRONG_CHILD_RE = /(?:小孩|孩子|孩童|娃娃|小家伙|奶娃|小丫头|小女孩|小男孩)[^。！？]{0,12}$/

/** 描述性称谓：常作「望着/看着 X」的宾语（「望着那盘坐的少年，道」——少年不是说话人），
 *  动词近旁捕获到它们而句首主语又有明确档位时，句首主语优先 */
const DESCRIPTIVE_NOUNS = ['少年', '老者', '男子', '女子', '老汉', '大汉', '汉子', '老头', '老翁', '公子', '少爷', '姑娘', '妇人', '老妇', '夫人', '青年', '中年人', '少女']

/** 多角色音色方案中 run 实际使用的 voice id。
 *  unknown 档解析：提取到人名 → 先查学习表（键可为名字前缀，如「纳兰」⊂「纳兰嫣然」）
 *  再默认男声；无名（「什么？」互文式）→ 旁白对立声部。 */
export function resolveRunVoice(
  run: SpeakerRun,
  plan: { maleVoice: string, femaleVoice: string, childVoice: string, learned?: Record<string, SpeakerKind> },
  narrationVoice: string,
  narrationFemale: boolean,
): string {
  const voiceOf = (kind: SpeakerKind) =>
    kind === 'male' ? (plan.maleVoice || narrationVoice)
      : kind === 'female' ? (plan.femaleVoice || narrationVoice)
        : (plan.childVoice || narrationVoice)
  if (run.kind === 'narration') return narrationVoice || plan.maleVoice
  if (run.kind !== 'unknown') return voiceOf(run.kind)
  if (run.speaker) {
    const learned = plan.learned ?? {}
    const hit = learned[run.speaker]
      ?? Object.entries(learned).find(([k]) => k && run.speaker!.includes(k))?.[1]
    if (hit) return voiceOf(hit)
    // 提取到人名但无任何性别线索：默认男声（具体角色多为男性视角主角）
    return plan.maleVoice || narrationVoice
  }
  // 无名对话：取旁白对立声部，保证至少与旁白可区分
  return narrationFemale ? (plan.maleVoice || narrationVoice) : (plan.femaleVoice || narrationVoice)
}

/** 从动词前的汉字串里剥出人名：剥尾部动作/连接词、剥首部虚词，剥完为空视为没提取到 */
function extractName(raw: string): string {
  let name = raw
  while (name.length > 1) {
    const stripped = name.replace(NAME_TAIL_RE, '')
    if (stripped === name) break
    name = stripped
  }
  while (name.length > 1 && NAME_HEAD_CHARS.includes(name[0]!)) {
    name = name.slice(1)
  }
  return name
}

/** 名字 → 档位：童（includes）→ 代词/词表（endsWith，短前缀逐级回退）→ 名内代词 → 女性名尾字 */
function kindFromName(name: string): SpeakerKind | null {
  if (CHILD_WORDS.some(h => name.includes(h))) return 'child'
  for (let len = name.length; len >= 2; len--) {
    const prefix = name.slice(0, len)
    if (prefix === '他' || MALE_SUFFIXES.some(h => prefix.endsWith(h))) return 'male'
    if (prefix === '她' || FEMALE_SUFFIXES.some(h => prefix.endsWith(h))) return 'female'
  }
  if (name === '他') return 'male'
  if (name === '她') return 'female'
  // 动作短语里带的代词（「她望着窗外说」「她摇了摇头」）
  if (name.includes('她')) return 'female'
  if (name.includes('他')) return 'male'
  // 纯名字：强女性尾字（薰儿/嫣然类命名惯例），判不出仍交学习/默认链
  if (FEMALE_NAME_CHARS.some(c => name.endsWith(c))) return 'female'
  return null
}

/** 窗口文本 → { name?, kind? }：动词模式提取人名，再按词表定档；无人名返回 kind null */
function attributeByVerbs(pre: string): { name: string | null, kind: SpeakerKind | null } {
  // 取离引号最近的一次动词匹配（最后一条），人名取动词前紧邻的汉字串
  let last: RegExpMatchArray | null = null
  for (const m of pre.matchAll(VERB_NAME_RE)) last = m
  if (!last) return { name: null, kind: null }
  const name = extractName(last[1]!)
  if (!name || VERB_ONLY_RE.test(pre)) return { name: null, kind: null }
  const kind = kindFromName(name)
  if (kind) return { name, kind }
  // 人名带上动作短语（「萧炎挥手道」）→ 缩到前 2 字当 speaker
  if (name.length > 3) return { name: name.slice(0, 2), kind: null }
  return { name, kind: null }
}

/** 主语候选兜底：动词所在句（最后一个句读之后）的首个逗号小节的 3/2/4 字前缀过词表
 *  （覆盖主语离动词过远、中间隔状语从句的写法：「小丫头拉着母亲的衣角，怯生生地问道」）。
 *  限定最后一句防吃到窗口里上一句话的主语；前缀过不了词表即自然放弃，无误伤面。 */
function attributeByLeadingSubject(pre: string): { name: string, kind: SpeakerKind } | null {
  const sentence = (pre.split(/[。！？；!?;]/).pop()) ?? ''
  const head = (sentence.split(/[，、,：:…—\s]/)[0]) ?? ''
  if (!head) return null
  for (const len of [3, 2, 4]) {
    if (head.length < len) continue
    const name = head.slice(0, len)
    const kind = kindFromName(name)
    if (kind) return { name, kind }
  }
  return null
}

/** 全段级 overrides：角色名（子串）命中归属窗（引号前旁白 + 引号后叙述）即生效。
 *  刻意不含引号内文本——对话里「被提及」的名字（「他要打败纳兰嫣然吗？」）不是说话人。 */
function attributeByOverrides(pre: string, post: string, overrides: Record<string, SpeakerKind>): { speaker: string, kind: SpeakerKind } | null {
  const ctx = pre + post
  for (const key of Object.keys(overrides)) {
    if (key && ctx.includes(key)) return { speaker: key, kind: overrides[key]! }
  }
  return null
}

/** 代词归属：前置窗取最后出现的 他/她，后置窗取最先出现的（「……」他说） */
function attributeByPronoun(pre: string, post: string): SpeakerKind | null {
  const preMatch = pre.match(/[他她][^他她]*$/)
  if (preMatch) return preMatch[0]!.startsWith('他') ? 'male' : 'female'
  const postMatch = post.match(/[他她]/)
  if (postMatch) return postMatch[0] === '他' ? 'male' : 'female'
  return null
}

/** 旁白窗内强童标记兜底（小孩喊道/小家伙笑道 等无名写法） */
function attributeByChildWord(pre: string): SpeakerKind | null {
  return STRONG_CHILD_RE.test(pre) ? 'child' : null
}

/** 归属窗：说话人描述常是长串（「身着明黄袍服的威严男子，期待的望着眼前的白发老者，
 *  问道。」从引号尾到动词 27 字）——12 字窗够不着动词会整段判 unknown 落错声部 */
const PRE_WINDOW = 32
const POST_WINDOW = 33

/**
 * 段落 → 语音 run 序列。text 应为清洗后的正文（控制字符已替换）。
 * 引号不成对按普通字符处理，空引号对整体丢弃；相邻同档 run 合并（unknown 因
 * speaker 可能不同不合并）。
 */
export function splitSpeakerRuns(text: string, overrides: Record<string, SpeakerKind> = {}): SpeakerRun[] {
  // 直引号降级判定：整段没有任何弯引号才把 " 当对话引号
  const hasCurly = text.includes('「') || text.includes('『') || text.includes('“')
  const pairs = hasCurly ? QUOTE_PAIRS : STRAIGHT_QUOTE_PAIRS
  const cutRe = hasCurly ? QUOTE_CUT_RE : QUOTE_CUT_RE_STRAIGHT
  const runs: SpeakerRun[] = []
  let narrationStart = 0
  let i = 0
  const pushNarration = (end: number) => {
    const t = text.slice(narrationStart, end).trim()
    if (t) runs.push({ text: t, kind: 'narration' })
  }

  while (i < text.length) {
    const open = text[i]!
    const close = pairs[open]
    if (!close) {
      i++
      continue
    }
    const closeIdx = text.indexOf(close, i + 1)
    if (closeIdx < 0) {
      // 引号不成对：当普通字符继续扫
      i++
      continue
    }
    const inner = text.slice(i + 1, closeIdx)
    if (!inner.trim()) {
      // 空引号：不产生对话 run，narrationStart 不动，前后旁白在结尾合成一段
      i = closeIdx + 1
      continue
    }
    const quoteOpen = i
    // 引号前旁白（须在 narrationStart 推进前入列）
    pushNarration(quoteOpen)
    const pre = text.slice(Math.max(narrationStart, quoteOpen - PRE_WINDOW), quoteOpen)
    // 后置归属窗截断在下一个引号前，防止串到后一句对话
    const post = (text.slice(closeIdx + 1, closeIdx + POST_WINDOW).split(cutRe)[0]) ?? ''
    narrationStart = closeIdx + 1
    i = closeIdx + 1
    let kind: SpeakerRun['kind'] = 'unknown'
    let speaker: string | undefined
    const byOverride = attributeByOverrides(pre, post, overrides)
    if (byOverride) {
      kind = byOverride.kind
      speaker = byOverride.speaker
    }
    else {
      let byVerb = attributeByVerbs(pre)
      if (!byVerb.name) byVerb = attributeByVerbs(post)
      // 句首主语：说话动词前是小节链时（「宫装美妇…望着少年，道」），动词近旁
      // 捕获常是「望着」的宾语（描述性称谓）而非说话人——主语有档位时优先
      const lead = attributeByLeadingSubject(pre)
      // 动词所在小节自带新主语（「云山冷声道」紧邻动词）→ 主语已切换，动词侧优先
      const lastSentence = (pre.split(/[。！？；!?;]/).pop()) ?? ''
      const lastSection = (lastSentence.split(/[，、,]/).pop()) ?? ''
      const subjectSwitch = !!byVerb.name && lastSection.startsWith(byVerb.name)
      const verbDescriptive = !!byVerb.name && !!byVerb.kind
        && DESCRIPTIVE_NOUNS.some(d => byVerb.name!.endsWith(d))
      if (lead && !subjectSwitch && (!byVerb.name || !byVerb.kind || verbDescriptive)) {
        speaker = lead.name
        kind = lead.kind
      }
      else if (byVerb.name && byVerb.kind) {
        speaker = byVerb.name
        kind = byVerb.kind
      }
      else if (lead && !subjectSwitch) {
        speaker = lead.name
        kind = lead.kind
      }
      else if (byVerb.name) {
        speaker = byVerb.name
        kind = 'unknown'
      }
      else {
        kind = attributeByPronoun(pre, post) ?? attributeByChildWord(pre) ?? 'unknown'
      }
    }
    runs.push({ text: text.slice(quoteOpen, closeIdx + 1).trim(), kind, speaker })
  }
  pushNarration(text.length)

  const merged: SpeakerRun[] = []
  for (const run of runs) {
    const prev = merged[merged.length - 1]
    if (prev && prev.kind === run.kind && prev.speaker === run.speaker && run.kind !== 'unknown') {
      prev.text = `${prev.text}${run.text}`
      continue
    }
    merged.push({ ...run })
  }
  return merged
}

/** 句首主语→本句代词（「纳兰嫣然一袭白裙，她负手而立」）：主语离动词隔小节时
 *  VERB_NAME_RE 会从「她」重新起匹配导致主语丢失，学习器补这一路候选 */
const SENTENCE_SUBJECT_PRONOUN_RE = /(?:^|[。！？；…\n])([\u4e00-\u9fff]{2,4})[^。！？\n…]{0,24}?([她他])/g

/** 名字出现次数（indexOf 循环，免 split 分配） */
function countOccurrences(text: string, name: string): number {
  let n = 0
  let idx = text.indexOf(name)
  while (idx >= 0) {
    n++
    idx = text.indexOf(name, idx + name.length)
  }
  return n
}

/**
 * 自动性别学习：章节全文扫描，按「名字 …她/他」的指代共现投票，推断角色性别。
 *
 * 中文小说旁白大量使用「萧薰儿掩口一笑，她眸光流转」式指代——名字后邻近句读内的
 * 她/他 是比命名惯例更强的性别信号。与词表互补：纯名字（纳兰嫣然）词表判不出，
 * 指代能判出。章节加载时调用一次，结果并入 plan.overrides（手动指定优先于学习结果）。
 *
 * 候选名两路：① 动词模式（复用 VERB_NAME_RE，萧炎沉声道）；② 句首主语+本句代词
 * （SENTENCE_SUBJECT_PRONOUN_RE，覆盖主语隔小节的写法；捕获可能带上后续小节尾字
 * 如「萧薰儿站」，回缩到全文出现 ≥2 次的最短前缀剥掉——overrides 是子串匹配，
 * 「萧薰」照样命中「萧薰儿」的归属窗）。
 * 置信门槛：名字全文出现 ≥2 次、总票 ≥2 且 多方 ≥ 2×少方；停用名过滤，最多 64 个。
 */
export function inferSpeakerGenders(text: string, limit = 64): Record<string, SpeakerKind> {
  if (!text) return {}
  const names = new Set<string>()
  const addCandidate = (raw: string) => {
    if (names.size >= limit * 4) return
    if (raw.length >= 2 && raw.length <= 4 && !NAME_STOPWORDS.has(raw) && !/[的了她它这那就都还很才只我你们个]/.test(raw)) {
      names.add(raw)
    }
  }
  for (const m of text.matchAll(VERB_NAME_RE)) addCandidate(extractName(m[1]!))
  for (const m of text.matchAll(SENTENCE_SUBJECT_PRONOUN_RE)) {
    const raw = m[1]!
    // 回缩到出现 ≥2 次的最短前缀（剥掉惰性捕获带上的小节尾字）
    let added = false
    for (let len = 2; len <= raw.length; len++) {
      const prefix = raw.slice(0, len)
      if (countOccurrences(text, prefix) >= 2) {
        addCandidate(prefix)
        added = true
        break
      }
    }
    if (!added) addCandidate(raw)
  }
  const learned: Record<string, SpeakerKind> = {}
  for (const name of names) {
    // 只学反复出现的名字：一次性名词组（今日之约 等）不值得给声音
    if (countOccurrences(text, name) < 2) continue
    let female = 0
    let male = 0
    let idx = text.indexOf(name)
    while (idx >= 0) {
      // 名字后 14 字窗（跨一个句读）内的第一个他/她：本句指代，跨太远会吃到别人句子的代词
      const pronoun = text.slice(idx + name.length, idx + name.length + 14).match(/[她他]/)?.[0]
      if (pronoun === '她') female++
      else if (pronoun === '他') male++
      idx = text.indexOf(name, idx + name.length)
    }
    const total = female + male
    if (total < 2) continue
    if (female >= 2 && female >= male * 2) learned[name] = 'female'
    else if (male >= 2 && male >= female * 2) learned[name] = 'male'
    if (Object.keys(learned).length >= limit) break
  }
  return learned
}
