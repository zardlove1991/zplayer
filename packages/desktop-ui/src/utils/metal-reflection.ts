/**
 * 金属反射卡（ReflectiveCard）：WebGL2 渲染一块随指针弹簧倾斜的金属板反光，
 * 以 screen 混合叠在海报图上。
 *
 * 移植源 = share-dialog.html 设计稿的 reflectiveCard IIFE（motion-effects 技能
 * 保真移植）：shader、弹簧常数、物理逻辑原样保留，勿改观感常量；本文件仅做
 * TS 化、降级返回 null 与生命周期封装（新增 dispose）。
 *
 * 降级路径（返回 null，调用方保留 CSS 描边/扫光兜底）：无 window（SSR）、
 * prefers-reduced-motion: reduce、WebGL2 上下文获取失败、shader 编译/链接
 * 失败、VAO/缓冲创建失败。
 *
 * dispose 契约：cancelAnimationFrame 停帧、断开 ResizeObserver 与
 * IntersectionObserver、摘除六个 pointer 监听、移除 root 的 rc-ready 类，
 * 并经 WEBGL_lose_context 显式丢弃 WebGL 上下文。
 */

export interface MetalReflectionOptions {
  root: HTMLElement
  poster: HTMLElement
  canvas: HTMLCanvasElement
}

export interface MetalReflectionHandle {
  dispose: () => void
}

const VERTEX = `#version 300 es
in vec2 aPosition;
out vec2 vUv;
void main(){vUv=aPosition*0.5+0.5;gl_Position=vec4(aPosition,0.0,1.0);}`

const PLATE = `#version 300 es
precision highp float;
in vec2 vUv;
out vec4 fragColor;
uniform vec2 uSize;
uniform float uRadius;
uniform float uScale;
uniform mat3 uRotate;
uniform vec3 uTint;
uniform float uRough;
uniform float uMetal;
uniform float uBlur;
uniform float uWarp;
uniform float uWarpScale;
uniform float uShine;
uniform float uBevel;
uniform float uGlare;
uniform vec2 uPointer;
const float VIEW = 900.0;
const float CONTENT = 46.0;
float hash(vec2 p){vec3 p3=fract(vec3(p.xyx)*0.1031);p3+=dot(p3,p3.yzx+33.33);return fract((p3.x+p3.y)*p3.z);}
vec2 hash2(vec2 p){vec3 p3=fract(vec3(p.xyx)*vec3(0.1031,0.103,0.0973));p3+=dot(p3,p3.yzx+33.33);return fract((p3.xx+p3.yz)*p3.zy)*2.0-1.0;}
vec3 gradientNoise(vec2 p){
  vec2 i=floor(p),f=fract(p);
  vec2 u=f*f*f*(f*(f*6.0-15.0)+10.0);
  vec2 du=30.0*f*f*(f*(f-2.0)+1.0);
  vec2 ga=hash2(i),gb=hash2(i+vec2(1.0,0.0)),gc=hash2(i+vec2(0.0,1.0)),gd=hash2(i+vec2(1.0,1.0));
  float va=dot(ga,f),vb=dot(gb,f-vec2(1.0,0.0)),vc=dot(gc,f-vec2(0.0,1.0)),vd=dot(gd,f-vec2(1.0,1.0));
  float k=va-vb-vc+vd;
  float value=va+u.x*(vb-va)+u.y*(vc-va)+u.x*u.y*k;
  vec2 slope=ga+u.x*(gb-ga)+u.y*(gc-ga)+u.x*u.y*(ga-gb-gc+gd)+du*(u.yx*k+vec2(vb,vc)-va);
  return vec3(value,slope);
}
float valueNoise(vec2 p){
  vec2 i=floor(p),f=fract(p);
  vec2 u=f*f*(3.0-2.0*f);
  return mix(mix(hash(i),hash(i+vec2(1.0,0.0)),u.x),mix(hash(i+vec2(0.0,1.0)),hash(i+vec2(1.0,1.0)),u.x),u.y);
}
float erf(float x){float x2=x*x;return sign(x)*sqrt(1.0-exp(-x2*(1.2732395+0.147*x2)/(1.0+0.147*x2)));}
float band(float x,float hw,float sigma){float s=1.4142136*max(sigma,0.0001);return 0.5*(erf((x+hw)/s)-erf((x-hw)/s));}
float strip(vec2 q,vec2 c,vec2 dir,float hw,vec2 sigma){vec2 n=vec2(-dir.y,dir.x);return band(dot(q-c,n),hw,length(sigma*n));}
const vec2 SWEEP=vec2(0.5,0.86);
float softbox(vec2 q,vec2 sigma){
  float key=strip(q,vec2(-0.1,-0.16),normalize(SWEEP),0.022,sigma+0.018);
  float top=band(q.y+0.6,0.12,sigma.y+0.05);
  float side=band(q.x-0.46,0.05,sigma.x+0.05);
  return key+top*0.8+side*0.35;
}
float room(vec2 q,vec2 sigma){
  float fall=smoothstep(-0.55,0.5,q.y);
  float flag=strip(q,vec2(0.24,-0.02),normalize(SWEEP),0.09,sigma+0.08);
  return mix(0.85,0.12,fall)*(1.0-0.6*flag);
}
void main(){
  vec2 p=vec2(vUv.x-0.5,0.5-vUv.y)*uSize;
  vec2 halfSize=uSize*0.5;
  float r=min(uRadius,min(halfSize.x,halfSize.y));
  vec2 corner=abs(p)-halfSize+r;
  vec2 side=vec2(p.x>=0.0?1.0:-1.0,p.y>=0.0?1.0:-1.0);
  float d; vec2 outward;
  if(corner.x>0.0&&corner.y>0.0){d=length(corner)-r;outward=normalize(corner)*side;}
  else if(corner.x>corner.y){d=corner.x-r;outward=vec2(side.x,0.0);}
  else{d=corner.y-r;outward=vec2(0.0,side.y);}
  float coverage=clamp(0.5-d*uScale,0.0,1.0);
  float chamferWidth=min(uBevel,max(r,1.0));
  float chamfer=chamferWidth>0.01?1.0-smoothstep(0.0,chamferWidth,-d):0.0;
  vec2 slope=outward*chamfer;
  vec2 wp=p/(220.0*uWarpScale);
  vec3 w1=gradientNoise(wp);
  vec3 w2=gradientNoise(wp*2.07+13.7);
  vec2 ripple=(w1.yz+w2.yz*0.5)*uWarp;
  slope+=ripple*0.008;
  float grain=valueNoise(vec2(p.x*0.008,p.y*0.55))*0.45+valueNoise(vec2(p.x*0.019+3.7,p.y*0.23))*0.35+valueNoise(vec2(p.x*0.004+9.2,p.y*0.09))*0.2;
  float brush=uRough*uRough;
  slope.y+=(grain-0.5)*brush*0.004;
  vec3 normal=uRotate*normalize(vec3(slope,1.0));
  vec3 position=uRotate*vec3(p,0.0);
  vec3 view=normalize(position-vec3(0.0,0.0,VIEW));
  vec3 bounce=reflect(view,normal);
  vec2 q=bounce.xy/max(bounce.z,0.2);
  vec2 footprint=fwidth(q);
  vec2 sigma=sqrt(vec2(uBlur/VIEW)*vec2(uBlur/VIEW)+footprint*footprint*0.5);
  sigma+=vec2(0.004,0.05)*uRough;
  vec3 scene=vec3(room(q,sigma));
  scene*=1.0+(grain-0.5)*brush*0.3;
  vec2 toPointer=(uPointer-p)/(120.0+uBlur*4.0);
  vec2 spread=toPointer*vec2(1.0,1.0/(1.0+2.5*uRough));
  float reach=dot(spread,spread);
  float glint=max(1.0+3.0*dot(slope,toPointer),0.0);
  float glare=(exp(-reach*1.6)+exp(-reach*0.35)*0.15)*glint*uGlare*(1.0+0.8*(grain-0.5)*brush);
  float highlight=(softbox(q,sigma)*uShine+glare)*mix(0.4,1.0,uMetal);
  vec3 dark=vec3(0.005,0.005,0.006)+uTint*(scene*0.05*uMetal+highlight*0.36);
  vec3 color=dark;
  color=min(color,0.7)+0.3*(1.0-exp(-max(color-0.7,0.0)/0.3));
  color=pow(clamp(color,0.0,1.0),vec3(1.0/2.2));
  color+=(hash(gl_FragCoord.xy)-0.5)/255.0;
  color=clamp(color,0.0,1.0);
  fragColor=vec4(color*coverage,coverage);
}`

export function initMetalReflection(opts: MetalReflectionOptions): MetalReflectionHandle | null {
  if (typeof window === 'undefined')
    return null
  if (window.matchMedia('(prefers-reduced-motion: reduce)').matches)
    return null

  const { root, poster, canvas } = opts
  const glRaw = canvas.getContext('webgl2', { alpha: true, premultipliedAlpha: true, antialias: false, depth: false, stencil: false, powerPreference: 'default' })
  if (!glRaw) return null // 无 WebGL2：保留 CSS 降级
  const gl: WebGL2RenderingContext = glRaw

  const clamp = (v: number, a: number, b: number) => Math.min(b, Math.max(a, v))
  const compile = (g: WebGL2RenderingContext, t: number, src: string): WebGLShader | null => {
    const s = g.createShader(t)
    if (!s)
      return null
    g.shaderSource(s, src)
    g.compileShader(s)
    if (!g.getShaderParameter(s, g.COMPILE_STATUS))
      return null
    return s
  }

  const vs = compile(gl, gl.VERTEX_SHADER, VERTEX)
  const fs = compile(gl, gl.FRAGMENT_SHADER, PLATE)
  const progRaw = gl.createProgram()
  if (!vs || !fs || !progRaw)
    return null
  const prog: WebGLProgram = progRaw
  gl.attachShader(prog, vs)
  gl.attachShader(prog, fs)
  gl.bindAttribLocation(prog, 0, 'aPosition')
  gl.linkProgram(prog)
  if (!gl.getProgramParameter(prog, gl.LINK_STATUS))
    return null
  const u: Record<string, WebGLUniformLocation | null> = {}
  const n = gl.getProgramParameter(prog, gl.ACTIVE_UNIFORMS)
  for (let i = 0; i < n; i++) {
    const info = gl.getActiveUniform(prog, i)
    if (info)
      u[info.name] = gl.getUniformLocation(prog, info.name)
  }
  const vaoRaw = gl.createVertexArray()
  const bufRaw = gl.createBuffer()
  if (!vaoRaw || !bufRaw)
    return null
  const vao: WebGLVertexArrayObject = vaoRaw
  const buf: WebGLBuffer = bufRaw
  gl.bindVertexArray(vao)
  gl.bindBuffer(gl.ARRAY_BUFFER, buf)
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW)
  gl.enableVertexAttribArray(0)
  gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0)
  gl.disable(gl.BLEND)
  gl.disable(gl.DEPTH_TEST)

  // 反射参数：沿用官方默认常量
  const S = { tint: [1, 1, 1], rough: 0.3, metal: 1, blur: 6, warp: 0.6, warpScale: 1, shine: 1, bevel: 3, glare: 0.5, tilt: 12, radius: 24 }
  const size = { w: 1, h: 1, scale: 1 }
  const x = { p: 0, v: 0, target: 0 }
  const y = { p: 0, v: 0, target: 0 }
  const light = { p: 0, target: 0 }
  const pointer = { x: 0, y: 0 }
  let raf = 0
  let last = 0
  let visible = true
  let presence = 1
  let presenceStart = 0
  let slowUntil = 0
  let touchId: number | null = null

  function write() {
    const a = S.tilt
    root.style.setProperty('--rc-rotate-x', `${(y.p * a).toFixed(3)  }deg`)
    root.style.setProperty('--rc-rotate-y', `${(-x.p * a).toFixed(3)  }deg`)
    const eased = 1 - (1 - presence)**3
    root.style.setProperty('--rc-presence', eased.toFixed(4))
    root.style.setProperty('--rc-lift', `${((1 - eased) * 14).toFixed(2)  }px`)
  }
  function resize() {
    size.w = poster.offsetWidth
    size.h = poster.offsetHeight
    size.scale = Math.min(window.devicePixelRatio || 1, 2)
    const w = Math.max(1, Math.round(size.w * size.scale))
    const h = Math.max(1, Math.round(size.h * size.scale))
    if (canvas.width !== w || canvas.height !== h) {
      canvas.width = w
      canvas.height = h
    }
    wake()
  }
  function draw() {
    const cx = Math.cos(y.p * S.tilt * Math.PI / 180)
    const sx = Math.sin(y.p * S.tilt * Math.PI / 180)
    const cy = Math.cos(-x.p * S.tilt * Math.PI / 180)
    const sy = Math.sin(-x.p * S.tilt * Math.PI / 180)
    const rot = new Float32Array([cy, sx * sy, -cx * sy, 0, cx, sx, sy, -sx * cy, cx * cy])
    gl.viewport(0, 0, canvas.width, canvas.height)
    gl.clearColor(0, 0, 0, 0)
    gl.clear(gl.COLOR_BUFFER_BIT)
    gl.useProgram(prog)
    gl.uniform2f(u.uSize, size.w, size.h)
    gl.uniform1f(u.uRadius, S.radius)
    gl.uniform1f(u.uScale, canvas.width / Math.max(1, size.w))
    gl.uniformMatrix3fv(u.uRotate, false, rot)
    gl.uniform3fv(u.uTint, S.tint)
    gl.uniform1f(u.uRough, S.rough)
    gl.uniform1f(u.uMetal, S.metal)
    gl.uniform1f(u.uBlur, S.blur)
    gl.uniform1f(u.uWarp, S.warp)
    gl.uniform1f(u.uWarpScale, S.warpScale)
    gl.uniform1f(u.uShine, S.shine)
    gl.uniform1f(u.uBevel, S.bevel)
    gl.uniform1f(u.uGlare, S.glare * light.p)
    gl.uniform2f(u.uPointer, pointer.x, pointer.y)
    gl.bindVertexArray(vao)
    gl.drawArrays(gl.TRIANGLES, 0, 3)
    gl.bindVertexArray(null)
  }
  function frame(now: number) {
    raf = 0
    const dt = Math.min(0.05, (now - last) / 1000 || 0)
    last = now
    const slow = now < slowUntil
    const stiffness = slow ? 24 : 120
    const damping = slow ? 9 : 16
    const steps = Math.max(1, Math.ceil(dt / (1 / 120)))
    const h = dt / steps
    for (let i = 0; i < steps; i++) {
      for (const a of [x, y]) {
        a.v += (stiffness * (a.target - a.p) - damping * a.v) * h
        a.p += a.v * h
      }
    }
    const tau = light.target > light.p ? 0.18 : slow ? 0.9 : 0.45
    light.p += (light.target - light.p) * (1 - Math.exp(-dt / tau))
    if (presence < 1)
      presence = clamp((now - presenceStart) / 650, 0, 1)
    const moving = Math.abs(x.target - x.p) > 0.0005 || Math.abs(y.target - y.p) > 0.0005 || Math.abs(x.v) > 0.0005 || Math.abs(y.v) > 0.0005 || Math.abs(light.target - light.p) > 0.002 || presence < 1
    if (!moving) {
      x.p = x.target
      y.p = y.target
      x.v = 0
      y.v = 0
      light.p = light.target
    }
    write()
    draw()
    if ((moving || light.p > 0.01) && visible)
      raf = requestAnimationFrame(frame)
  }
  function wake() {
    if (raf || !visible) return
    last = performance.now()
    raf = requestAnimationFrame(frame)
  }
  function aim(nx: number, ny: number, on: boolean) {
    x.target = clamp(nx, -1, 1)
    y.target = clamp(ny, -1, 1)
    light.target = on ? 1 : 0
    slowUntil = 0
    wake()
  }
  function aimAt(e: PointerEvent) {
    const r = root.getBoundingClientRect()
    if (!r.width || !r.height) return
    const nx = ((e.clientX - r.left) / r.width) * 2 - 1
    const ny = ((e.clientY - r.top) / r.height) * 2 - 1
    pointer.x = nx * size.w * 0.5
    pointer.y = ny * size.h * 0.5
    aim(nx, ny, true)
  }
  function release() {
    aim(0, 0, false)
  }
  const onPointerEnter = (e: PointerEvent) => {
    if (e.pointerType === 'mouse') aimAt(e)
  }
  const onPointerMove = (e: PointerEvent) => {
    if (e.pointerType === 'mouse' || e.pointerId === touchId) aimAt(e)
  }
  const onPointerLeave = (e: PointerEvent) => {
    if (e.pointerType === 'mouse') release()
  }
  const onPointerDown = (e: PointerEvent) => {
    if (e.pointerType === 'mouse') return
    touchId = e.pointerId
    aimAt(e)
  }
  const onPointerUp = (e: PointerEvent) => {
    if (e.pointerId !== touchId) return
    touchId = null
    release()
  }
  const onPointerCancel = (e: PointerEvent) => {
    if (e.pointerId !== touchId) return
    touchId = null
    release()
  }
  root.addEventListener('pointerenter', onPointerEnter)
  root.addEventListener('pointermove', onPointerMove)
  root.addEventListener('pointerleave', onPointerLeave)
  root.addEventListener('pointerdown', onPointerDown)
  root.addEventListener('pointerup', onPointerUp)
  root.addEventListener('pointercancel', onPointerCancel)
  const ro = new ResizeObserver(resize)
  ro.observe(poster)
  let io: IntersectionObserver | null = null
  if (typeof IntersectionObserver !== 'undefined') {
    io = new IntersectionObserver((entries) => {
      visible = entries.some(en => en.isIntersecting)
      wake()
    })
    io.observe(root)
  }
  resize()
  x.p = 0.62
  y.p = -0.55
  light.p = 1
  pointer.x = 0.62 * size.w * 0.5
  pointer.y = -0.55 * size.h * 0.5
  presence = 0
  presenceStart = performance.now()
  slowUntil = performance.now() + 1400
  write()
  wake()
  root.classList.add('rc-ready')

  function dispose() {
    cancelAnimationFrame(raf)
    raf = 0
    ro.disconnect()
    io?.disconnect()
    root.removeEventListener('pointerenter', onPointerEnter)
    root.removeEventListener('pointermove', onPointerMove)
    root.removeEventListener('pointerleave', onPointerLeave)
    root.removeEventListener('pointerdown', onPointerDown)
    root.removeEventListener('pointerup', onPointerUp)
    root.removeEventListener('pointercancel', onPointerCancel)
    root.classList.remove('rc-ready')
    gl.getExtension('WEBGL_lose_context')?.loseContext()
  }
  return { dispose }
}
