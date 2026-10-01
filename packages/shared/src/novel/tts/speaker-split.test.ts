import { describe, expect, it } from 'vitest'
import { inferSpeakerGenders, resolveRunVoice, splitSpeakerRuns } from './speaker-split'

describe('splitSpeakerRuns 引号切分', () => {
  it('纯旁白 → 单个 narration run', () => {
    expect(splitSpeakerRuns('清晨的山谷静得能听见露水滑落。')).toEqual([
      { text: '清晨的山谷静得能听见露水滑落。', kind: 'narration' },
    ])
  })

  it('引号内 = 对话、引号外 = 旁白，动词前提取人名（unknown 档，speaker 留档）', () => {
    const runs = splitSpeakerRuns('萧炎冷笑道：「三十年河东，三十年河西，莫欺少年穷！」')
    expect(runs).toEqual([
      { text: '萧炎冷笑道：', kind: 'narration' },
      { text: '「三十年河东，三十年河西，莫欺少年穷！」', kind: 'unknown', speaker: '萧炎' },
    ])
  })

  it('一段多句对话交替：对话/旁白交错（他→male、她→female 代词归属）', () => {
    const runs = splitSpeakerRuns('他推门而入。「你来了。」她头也不抬。「嗯。」他应了一声。')
    expect(runs.map(r => r.kind)).toEqual(['narration', 'male', 'narration', 'female', 'narration'])
  })

  it('引号不成对按普通字符处理', () => {
    expect(splitSpeakerRuns('这是个未闭合的「引号文本')).toEqual([
      { text: '这是个未闭合的「引号文本', kind: 'narration' },
    ])
  })

  it('空引号跳过（不产生对话 run，并入旁白）', () => {
    expect(splitSpeakerRuns('他说：「」。然后走了。')).toEqual([
      { text: '他说：「」。然后走了。', kind: 'narration' },
    ])
  })

  it('嵌套异型引号随外层（「外『内』外」单 run）', () => {
    const runs = splitSpeakerRuns('她轻声道：「他只留下一句『勿念』。」')
    expect(runs.filter(r => r.kind !== 'narration')).toHaveLength(1)
    expect(runs[1]!.text).toBe('「他只留下一句『勿念』。」')
  })

  it('弯引号 “” 同样识别，后置归属（她…说 → female）', () => {
    const runs = splitSpeakerRuns('“今晚月色真好。”她望着窗外说。')
    expect(runs).toHaveLength(2)
    expect(runs[0]!.text).toBe('“今晚月色真好。”')
    expect(runs[0]!.kind).toBe('female')
    expect(runs[1]!.kind).toBe('narration')
  })

  it('直引号降级：段内没有任何弯引号时 "…" 识别为对话（书源清洗弯引号的兜底）', () => {
    const runs = splitSpeakerRuns('萧炎说道："站住！"众人一惊。')
    expect(runs).toHaveLength(3)
    expect(runs[1]!.text).toBe('"站住！"')
    expect(runs[1]!.kind).toBe('unknown')
    expect(runs[1]!.speaker).toBe('萧炎')
  })

  it('有弯引号的段落里直引号按普通字符（防英文引语误判）', () => {
    const runs = splitSpeakerRuns('他念了声「WELCOME」，又用英文说了句 "Thank you"。')
    expect(runs).toHaveLength(3)
    expect(runs[1]!.kind).not.toBe('narration')
    // 直引号原样留在旁白文本里，没有被当对话切走
    expect(runs[2]!.kind).toBe('narration')
    expect(runs[2]!.text).toContain('"Thank you"')
  })
})

describe('splitSpeakerRuns 说话人定档', () => {
  it('她 → female', () => {
    const runs = splitSpeakerRuns('她摇了摇头，轻声道：「我不去。」')
    expect(runs[1]!.kind).toBe('female')
  })

  it('他 → male', () => {
    const runs = splitSpeakerRuns('他喊道：「站住！」')
    expect(runs[1]!.kind).toBe('male')
  })

  it('称谓词表：妹妹 → female、老者 → male、小丫头 → child（童优先于女）', () => {
    expect(splitSpeakerRuns('妹妹撅嘴道：「不嘛。」')[1]!.kind).toBe('female')
    expect(splitSpeakerRuns('老者捋须笑道：「孺子可教。」')[1]!.kind).toBe('male')
    expect(splitSpeakerRuns('小丫头拍手喊道：「哥哥好厉害！」')[1]!.kind).toBe('child')
  })

  it('后置归属：「……」萧炎道', () => {
    const runs = splitSpeakerRuns('「都退下。」萧炎挥手道。')
    expect(runs[0]!.kind).toBe('unknown')
    expect(runs[0]!.speaker).toBe('萧炎')
  })

  it('overrides 优先级最高（角色名子串命中上下文）', () => {
    const runs = splitSpeakerRuns('萧薰儿淡淡道：「知道了。」', { 萧薰儿: 'female' })
    expect(runs[1]!.kind).toBe('female')
    expect(runs[1]!.speaker).toBe('萧薰儿')
  })

  it('overrides 不吃引号内的提及（被谈论的人不是说话人）', () => {
    const runs = splitSpeakerRuns('小丫头问道：「娘亲，纳兰嫣然厉害吗？」', { 纳兰嫣然: 'female' })
    expect(runs[1]!.kind).toBe('child')
    expect(runs[1]!.speaker).not.toBe('纳兰嫣然')
  })

  it('主语候选兜底：主语隔状语从句离动词太远（小丫头…怯生生地问道 → child）', () => {
    const runs = splitSpeakerRuns('小丫头拉着母亲的衣角，怯生生地问道：「娘亲，我们能进去吗？」')
    expect(runs[1]!.kind).toBe('child')
  })

  it('主语候选不误伤残句窗口（「他疯了！」有人惊呼 → unknown）', () => {
    const runs = splitSpeakerRuns('「他疯了！」有人惊呼。')
    expect(runs[0]!.kind).toBe('unknown')
  })

  it('女性名尾字：萧薰儿 → female（纯名字命名惯例兜底）', () => {
    const runs = splitSpeakerRuns('萧薰儿淡淡道：「知道了。」')
    expect(runs[1]!.kind).toBe('female')
  })

  it('男性名字不被女性尾字误伤（萧炎仍走默认男声链）', () => {
    const runs = splitSpeakerRuns('萧炎冷笑道：「莫欺少年穷！」')
    expect(runs[1]!.kind).toBe('unknown')
    expect(runs[1]!.speaker).toBe('萧炎')
  })

  it('无名对话（互文式）→ unknown 无 speaker，由引擎按旁白对立声部解析', () => {
    const runs = splitSpeakerRuns('「什么？」「你说呢？」')
    expect(runs).toHaveLength(2)
    expect(runs[0]!.kind).toBe('unknown')
    expect(runs[0]!.speaker).toBeUndefined()
    expect(runs[1]!.kind).toBe('unknown')
  })

  it('取离引号最近的动词（前文他人动词不干扰本次归属）', () => {
    const runs = splitSpeakerRuns('她说的没错。萧炎却道：「不一样。」')
    expect(runs[1]!.speaker).toBe('萧炎')
  })

  it('动作修饰词剥除：点点头/微微一笑 不混入人名', () => {
    expect(splitSpeakerRuns('萧炎点点头，道：「嗯。」')[1]!.speaker).toBe('萧炎')
    expect(splitSpeakerRuns('萧炎微微一笑，道：「巧了。」')[1]!.speaker).toBe('萧炎')
  })

  it('长描述句（用户实测）：说话人描述在引号后 27 字，窗扩到 32 字够到动词（白发老者→male）', () => {
    const runs = splitSpeakerRuns('「秦师，如今元儿已是十三，一般这个年龄的少年，都已八脉成形，可以开始修炼了，那元儿？」身着明黄袍服的威严男子，期待的望着眼前的白发老者，问道。')
    expect(runs).toHaveLength(2)
    expect(runs[0]!.kind).toBe('male')
    expect(runs[0]!.speaker).toBe('白发老者')
    expect(runs[1]!.kind).toBe('narration')
  })

  it('称谓词表补男子/女子', () => {
    expect(splitSpeakerRuns('威严男子沉声道：「放肆。」')[1]!.kind).toBe('male')
    expect(splitSpeakerRuns('红衣女子轻笑道：「公子说笑了。」')[1]!.kind).toBe('female')
  })

  it('长描述句（用户实测二）：望着+描述性宾语不是说话人，句首主语优先（宫装美妇→female）', () => {
    const runs = splitSpeakerRuns('宫装美妇却是摆了摆手，眼露哀色的望着那盘坐在床榻上的少年，道：“元儿体内之毒，三年爆发一次，又该如何？”')
    expect(runs).toHaveLength(2)
    expect(runs[0]!.kind).toBe('narration')
    expect(runs[1]!.kind).toBe('female')
    expect(runs[1]!.speaker).toBe('宫装美妇')
  })

  it('动词小节自带新主语（云山冷声道）→ 动词侧优先，不被句首主语劫持', () => {
    const runs = splitSpeakerRuns('萧薰儿看向云山，云山冷声道：「退下。」')
    expect(runs[1]!.speaker).toBe('云山')
    expect(runs[1]!.kind).toBe('unknown')
  })
})

describe('inferSpeakerGenders 自动性别学习', () => {
  it('按「名字…她/他」指代投票：萧薰儿→female、萧炎→male', () => {
    const text = '萧薰儿掩口一笑，她眸光流转。一旁的萧炎皱眉，他冷哼一声。萧薰儿轻声道：「你输了。」她转身就走。萧炎道：「再来。」他盯着她。'
    const learned = inferSpeakerGenders(text)
    // 句首候选路可能额外学到名字前缀（萧薰 等，子串匹配照样命中归属窗），逐 key 断言
    expect(learned['萧薰儿']).toBe('female')
    expect(learned['萧炎']).toBe('male')
    for (const [name, kind] of Object.entries(learned)) {
      // 前缀 key 必须是已知名字的前缀（防误学无关词）
      expect(['萧薰儿', '萧炎'].some(n => n.startsWith(name) || name === n)).toBe(true)
      expect(kind === 'male' || kind === 'female').toBe(true)
      void name
    }
  })

  it('置信门槛：总票 <2 或双方打平不判定', () => {
    // 纳兰嫣然只出现一次且带她 → 票数不足，不学
    expect(inferSpeakerGenders('纳兰嫣然轻笑，她转身离开。')).toEqual({})
    // 2:2 打平 → 冲突不判定
    const mixed = '赵无敌皱眉，他哼了一声。赵无敌掩面，她却笑了。赵无敌又开口，他摇头。赵无敌转身，她拉住他。'
    expect(inferSpeakerGenders(mixed)).toEqual({})
  })

  it('停用名与代词捕获不进学习结果', () => {
    const text = '众人哗然，他们议论纷纷。他们喊道：「什么！」她说完便走，她脚步不停，她头也不回。'
    const learned = inferSpeakerGenders(text)
    expect(Object.keys(learned)).toHaveLength(0)
  })
})

describe('resolveRunVoice', () => {
  const plan = { maleVoice: 'M', femaleVoice: 'F', childVoice: 'C' }
  const run = (kind: 'narration' | 'male' | 'female' | 'child' | 'unknown', speaker?: string) => ({ text: 'x', kind, speaker })

  it('narration 恒用主语音（旁白）', () => {
    expect(resolveRunVoice(run('narration'), plan, 'N', true)).toBe('N')
  })

  it('明确档位直接映射', () => {
    expect(resolveRunVoice(run('male'), plan, 'N', true)).toBe('M')
    expect(resolveRunVoice(run('female'), plan, 'N', false)).toBe('F')
    expect(resolveRunVoice(run('child'), plan, 'N', false)).toBe('C')
  })

  it('unknown：有 speaker 先查学习表（键可为名字前缀），无线索才默认男声', () => {
    const plan = { maleVoice: 'M', femaleVoice: 'F', childVoice: 'C', learned: { 纳兰: 'female' as const } }
    // 纳兰嫣然说话、词表判不出 → 学习表前缀命中 → 女声（而非默认男声）
    expect(resolveRunVoice(run('unknown', '纳兰嫣然'), plan, 'N', false)).toBe('F')
    // 不在学习表 → 维持男声默认
    expect(resolveRunVoice(run('unknown', '萧炎'), plan, 'N', false)).toBe('M')
  })

  it('unknown：有 speaker 默认男声；无 speaker 取旁白对立声部', () => {
    expect(resolveRunVoice(run('unknown', '萧炎'), plan, 'N', false)).toBe('M')
    expect(resolveRunVoice(run('unknown'), plan, 'N', true)).toBe('M') // 旁白女声 → 对立男声
    expect(resolveRunVoice(run('unknown'), plan, 'N', false)).toBe('F') // 旁白男声 → 对立女声
  })

  it('档位音色缺省时回退旁白音色', () => {
    expect(resolveRunVoice(run('child'), { maleVoice: '', femaleVoice: '', childVoice: '' }, 'N', true)).toBe('N')
  })
})
