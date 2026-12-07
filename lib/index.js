/**
 * model —— 白膜预演
 *
 * 用方盒子和圆柱摆出三维空间，从任意机位出白膜图。
 * 出的图不是成品，是给画图模型的「骨架」。
 *
 * 能力边界（写在这里，免得以后误会）：
 *   能建：方盒 / 平面 / 圆柱 / 光照方向 / 任意机位
 *   不能建：人、曲面、布褶、材质 —— 有机形状一律建不了
 *
 * 为什么自己写渲染器而不用 Blender：
 *   这台机器上没有 Blender，装起来是几百 MB，而且它是个外部程序。
 *   白膜只需要「空间对、透视对」，不需要真实感。
 *   一个 z-buffer 光栅化器足够了，零依赖。
 */
import { existsSync, mkdirSync, readFileSync, readdirSync, unlinkSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { homedir } from 'node:os'
import zlib from 'node:zlib'

export const name = 'model'
export const inject = ['tools', 'webServer']

// ---------------------------------------------------------------- PNG 编码
// Node 没有内置 PNG 编码器。用 zlib + 自己算 CRC，五十行就够，不必装包。

const CRC_TABLE = (() => {
  const t = new Int32Array(256)
  for (let n = 0; n < 256; n++) {
    let c = n
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
    t[n] = c
  }
  return t
})()

function crc32(buf) {
  let c = -1
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8)
  return (c ^ -1) >>> 0
}

function chunk(type, data) {
  const len = Buffer.alloc(4)
  len.writeUInt32BE(data.length, 0)
  const td = Buffer.concat([Buffer.from(type, 'ascii'), data])
  const crc = Buffer.alloc(4)
  crc.writeUInt32BE(crc32(td), 0)
  return Buffer.concat([len, td, crc])
}

function encodePNG(w, h, rgb) {
  const stride = w * 3
  const raw = Buffer.alloc((stride + 1) * h)
  for (let y = 0; y < h; y++) {
    raw[y * (stride + 1)] = 0 // filter: none
    rgb.copy(raw, y * (stride + 1) + 1, y * stride, (y + 1) * stride)
  }
  const ihdr = Buffer.alloc(13)
  ihdr.writeUInt32BE(w, 0)
  ihdr.writeUInt32BE(h, 4)
  ihdr[8] = 8       // bit depth
  ihdr[9] = 2       // color type: truecolor
  ihdr[10] = 0
  ihdr[11] = 0
  ihdr[12] = 0
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', zlib.deflateSync(raw, { level: 6 })),
    chunk('IEND', Buffer.alloc(0)),
  ])
}

// ---------------------------------------------------------------- PNG 解码
// 立绘要贴进场景，就得能读 PNG。
// 只支持我们自己会遇到的格式：8 位、非隔行、彩色(2) / 带透明(6)、灰度(0)。
// 够用了 —— 不追求通用。

function decodePNG(buf) {
  if (buf.length < 8 || buf[0] !== 0x89 || buf[1] !== 0x50) throw new Error('不是 PNG')
  let p = 8
  let w = 0
  let h = 0
  let bitDepth = 8
  let colorType = 6
  const idat = []

  while (p < buf.length) {
    const len = buf.readUInt32BE(p)
    const type = buf.toString('ascii', p + 4, p + 8)
    const data = buf.subarray(p + 8, p + 8 + len)
    if (type === 'IHDR') {
      w = data.readUInt32BE(0)
      h = data.readUInt32BE(4)
      bitDepth = data[8]
      colorType = data[9]
      if (data[12] !== 0) throw new Error('不支持隔行 PNG')
    } else if (type === 'IDAT') {
      idat.push(data)
    } else if (type === 'IEND') {
      break
    }
    p += 12 + len
  }
  if (!w || !h) throw new Error('PNG 头读不到尺寸')
  if (bitDepth !== 8) throw new Error(`只支持 8 位，这张是 ${bitDepth} 位`)

  const channels = colorType === 6 ? 4 : colorType === 2 ? 3 : colorType === 0 ? 1 : 0
  if (!channels) throw new Error(`不支持的色彩类型 ${colorType}`)

  const raw = zlib.inflateSync(Buffer.concat(idat))
  const stride = w * channels
  const out = Buffer.alloc(w * h * 4)
  const prev = Buffer.alloc(stride)
  const cur = Buffer.alloc(stride)

  let q = 0
  for (let y = 0; y < h; y++) {
    const ft = raw[q++]
    raw.copy(cur, 0, q, q + stride)
    q += stride
    // 反过滤，五种
    for (let i = 0; i < stride; i++) {
      const a = i >= channels ? cur[i - channels] : 0
      const b = prev[i]
      const c = i >= channels ? prev[i - channels] : 0
      let v = cur[i]
      if (ft === 1) v += a
      else if (ft === 2) v += b
      else if (ft === 3) v += (a + b) >> 1
      else if (ft === 4) {
        const pp = a + b - c
        const pa = Math.abs(pp - a)
        const pb = Math.abs(pp - b)
        const pc = Math.abs(pp - c)
        v += pa <= pb && pa <= pc ? a : pb <= pc ? b : c
      }
      cur[i] = v & 0xff
    }
    for (let x = 0; x < w; x++) {
      const s = x * channels
      const d = (y * w + x) * 4
      if (channels === 4) {
        out[d] = cur[s]; out[d + 1] = cur[s + 1]; out[d + 2] = cur[s + 2]; out[d + 3] = cur[s + 3]
      } else if (channels === 3) {
        out[d] = cur[s]; out[d + 1] = cur[s + 1]; out[d + 2] = cur[s + 2]; out[d + 3] = 255
      } else {
        out[d] = cur[s]; out[d + 1] = cur[s]; out[d + 2] = cur[s]; out[d + 3] = 255
      }
    }
    cur.copy(prev)
  }
  return { w, h, data: out }
}

/**
 * 把人设图的白底变成透明。
 *
 * 不能用「接近白色就透明」—— 白足袋、白半襟、白色的高光都会被吃掉。
 * 用从四条边灌水的办法：只有和白底连成一片的白色才算背景。
 *
 * 结果写回 data 的 alpha 通道，只算一次（纹理有缓存）。
 */
function keyWhiteBackground(tex) {
  const { w, h, data } = tex
  const n = w * h
  const bg = new Uint8Array(n)
  const near = (i) => data[i * 4] > 236 && data[i * 4 + 1] > 236 && data[i * 4 + 2] > 236
  const stack = []
  const push = (x, y) => {
    if (x < 0 || y < 0 || x >= w || y >= h) return
    const i = y * w + x
    if (bg[i] || !near(i)) return
    bg[i] = 1
    stack.push(i)
  }
  for (let x = 0; x < w; x++) { push(x, 0); push(x, h - 1) }
  for (let y = 0; y < h; y++) { push(0, y); push(w - 1, y) }
  while (stack.length) {
    const i = stack.pop()
    const x = i % w
    const y = (i - x) / w
    push(x + 1, y); push(x - 1, y); push(x, y + 1); push(x, y - 1)
  }
  for (let i = 0; i < n; i++) if (bg[i]) data[i * 4 + 3] = 0
  return tex
}

// ---------------------------------------------------------------- 数学

const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]]
const cross = (a, b) => [
  a[1] * b[2] - a[2] * b[1],
  a[2] * b[0] - a[0] * b[2],
  a[0] * b[1] - a[1] * b[0],
]
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
const norm = (a) => {
  const l = Math.hypot(a[0], a[1], a[2]) || 1
  return [a[0] / l, a[1] / l, a[2] / l]
}

/** 绕 Y 轴旋转（建场景时用来摆斜放的家具） */
function rotY(p, deg) {
  const a = (deg * Math.PI) / 180
  const c = Math.cos(a)
  const s = Math.sin(a)
  return [c * p[0] + s * p[2], p[1], -s * p[0] + c * p[2]]
}

// ---------------------------------------------------------------- 网格

/**
 * 一个对象 → 三角形列表
 *   三角形 = { a, b, c（世界坐标）, gray（0-255）, tag }
 */
function meshOf(obj) {
  const pos = obj.pos || [0, 0, 0]
  const rot = obj.rot || 0
  const gray = obj.gray == null ? 208 : obj.gray
  const tris = []

  const pushQuad = (p0, p1, p2, p3) => {
    const t = (p) => {
      const q = rotY(p, rot)
      return [q[0] + pos[0], q[1] + pos[1], q[2] + pos[2]]
    }
    const A = t(p0)
    const B = t(p1)
    const C = t(p2)
    const D = t(p3)
    tris.push({ a: A, b: B, c: C, gray })
    tris.push({ a: A, b: C, c: D, gray })
  }

  if (obj.type === 'box' || !obj.type) {
    const [w, h, d] = obj.size || [1, 1, 1]
    const x = w / 2
    const y = h / 2
    const z = d / 2
    // 8 个角
    const c000 = [-x, -y, -z], c100 = [x, -y, -z], c110 = [x, y, -z], c010 = [-x, y, -z]
    const c001 = [-x, -y, z], c101 = [x, -y, z], c111 = [x, y, z], c011 = [-x, y, z]
    pushQuad(c001, c101, c111, c011) // 前
    pushQuad(c100, c000, c010, c110) // 后
    pushQuad(c000, c001, c011, c010) // 左
    pushQuad(c101, c100, c110, c111) // 右
    pushQuad(c010, c011, c111, c110) // 上
    pushQuad(c000, c100, c101, c001) // 下
  } else if (obj.type === 'plane') {
    // 水平平面（y 方向为法线），size = [w, d]
    const [w, d] = obj.size || [10, 10]
    const x = w / 2
    const z = d / 2
    pushQuad([-x, 0, z], [x, 0, z], [x, 0, -z], [-x, 0, -z])
  } else if (obj.type === 'person') {
    // 人物占位 —— 不是给人看的模型，是给人量比例的
    //
    //   雪国那次合成，没人能判断「她跟座位的大小对不对」，
    //   结果人做小了一半，来回调了四遍。
    //   放一个 1.6 米的灰模进去，比例一眼就看出来。
    //
    //   由头/躯干/胯/两条腿/两条手臂组成，站姿，总高 = h（默认 1.6 米）
    const ph = obj.h || 1.6
    const u = ph / 1.6
    const body = [
      [0, 1.50, 0, 0.22, 0.24, 0.20],        // 头
      [0, 1.12, 0, 0.34, 0.52, 0.20],        // 躯干
      [0, 0.78, 0, 0.30, 0.20, 0.18],        // 胯
      [-0.09, 0.40, 0, 0.14, 0.72, 0.16],    // 左腿
      [0.09, 0.40, 0, 0.14, 0.72, 0.16],     // 右腿
      [-0.24, 1.14, 0, 0.10, 0.46, 0.12],    // 左臂
      [0.24, 1.14, 0, 0.10, 0.46, 0.12],     // 右臂
    ]
    for (const [bx, by, bz, sw, sh, sd] of body) {
      const c = [bx * u, by * u, bz * u]
      const s = [sw * u, sh * u, sd * u]
      const p = [pos[0] + c[0], pos[1] + c[1], pos[2] + c[2]]
      for (const t of meshOf({ type: 'box', pos: p, size: s, gray: gray + 6, rot })) tris.push(t)
    }
  } else if (obj.type === 'cyl') {
    // 竖直圆柱：r 半径、h 高，绕 y 轴
    const r = obj.r || 0.5
    const h = obj.h || 1
    const seg = obj.seg || 16
    const y0 = -h / 2
    const y1 = h / 2
    const pt = (i, y) => {
      const a = (i / seg) * Math.PI * 2
      return [Math.cos(a) * r, y, Math.sin(a) * r]
    }
    for (let i = 0; i < seg; i++) {
      const a0 = pt(i, y0), a1 = pt(i + 1, y0), b0 = pt(i, y1), b1 = pt(i + 1, y1)
      const t = (p) => {
        const q = rotY(p, rot)
        return [q[0] + pos[0], q[1] + pos[1], q[2] + pos[2]]
      }
      const A0 = t(a0), A1 = t(a1), B0 = t(b0), B1 = t(b1)
      tris.push({ a: A0, b: A1, c: B1, gray })
      tris.push({ a: A0, b: B1, c: B0, gray })
      // 顶盖
      tris.push({ a: t([0, y1, 0]), b: B0, c: B1, gray: gray + 12 })
    }
  }
  return tris
}

// ---------------------------------------------------------------- 相机

function makeCamera(cam) {
  const pos = cam.pos || [0, 1.5, 3]
  let yaw
  let pitch
  if (cam.target) {
    const f = norm(sub(cam.target, pos))
    // yaw 的 x 符号 —— 第一版写成了 atan2(f[0], -f[2])，错在 x 上。
    //   相机空间里 yaw 的旋转是 R_y(-yaw)，要让 forward 落到 (0,0,-1)，
    //   解得 yaw = atan2(-fx, -fz)。写成 atan2(fx, -fz) 会把目标转出画面，
    //   表现就是「用 target 指定的机位渲染出来是空的」。
    yaw = Math.atan2(-f[0], -f[2])
    pitch = Math.asin(Math.max(-1, Math.min(1, f[1])))
  } else {
    yaw = ((cam.yaw || 0) * Math.PI) / 180
    pitch = ((cam.pitch || 0) * Math.PI) / 180
  }
  const fov = ((cam.fov || 50) * Math.PI) / 180
  return { pos, yaw, pitch, fov, tan: Math.tan(fov / 2) }
}

/** 世界 → 相机空间（相机看向 -z） */
function toCam(cam, p) {
  let q = sub(p, cam.pos)
  const cy = Math.cos(-cam.yaw)
  const sy = Math.sin(-cam.yaw)
  q = [cy * q[0] + sy * q[2], q[1], -sy * q[0] + cy * q[2]]
  const cp = Math.cos(-cam.pitch)
  const sp = Math.sin(-cam.pitch)
  return [q[0], cp * q[1] - sp * q[2], sp * q[1] + cp * q[2]]
}

// ---------------------------------------------------------------- 渲染

const LIGHT = norm([0.45, 0.85, 0.30])
const AMBIENT = 0.34

/** 场景包围盒 —— 网格范围和「绕场景中心转」都要用 */
function sceneBounds(sc) {
  const mn = [Infinity, Infinity, Infinity]
  const mx = [-Infinity, -Infinity, -Infinity]
  for (const obj of (sc && sc.objects) || []) {
    const p = obj.pos || [0, 0, 0]
    const half = obj.type === 'cyl'
      ? [obj.r || 0.5, (obj.h || 1) / 2, obj.r || 0.5]
      : obj.type === 'plane'
        ? [(obj.size?.[0] || 10) / 2, 0, (obj.size?.[1] || 10) / 2]
        : obj.type === 'person'
          ? [0.3 * ((obj.h || 1.6) / 1.6), (obj.h || 1.6) / 2, 0.3 * ((obj.h || 1.6) / 1.6)]
          : [(obj.size?.[0] || 1) / 2, (obj.size?.[1] || 1) / 2, (obj.size?.[2] || 1) / 2]
    for (let i = 0; i < 3; i++) {
      if (!Number.isFinite(p[i])) continue
      mn[i] = Math.min(mn[i], p[i] - half[i])
      mx[i] = Math.max(mx[i], p[i] + half[i])
    }
  }
  if (!Number.isFinite(mn[0])) return { mn: [-3, 0, -6], mx: [3, 3, 3] }
  return { mn, mx }
}

/**
 * mode:
 *   white —— 阴天白膜，看形体
 *   line  —— 消隐线稿，看构图（白纸上画墨线）
 *
 * opts:
 *   grid       地面网格（半米一格，一米一深格）—— 摆东西和判断尺度用
 *   highlight  高亮某个物体的序号（面板选中时用）
 *   ortho      正交投影（三视图用，没有透视）
 *   orthoScale 正交时画面的半高（米）
 */
function render(scene, camCfg, W, H, mode, opts) {
  const o = opts || {}
  const cam = makeCamera(camCfg)
  const f = H / 2 / cam.tan // 用高度算焦距，保证 16:9 时不拉伸

  const ortho = !!camCfg.ortho
  const oScale = Number(camCfg.orthoScale) || 3.2
  const oK = (H / 2) / oScale

  /** 相机空间 → 屏幕。正交和透视只差这一处。 */
  const proj = (p) => {
    const z = -p[2]
    if (ortho) return { s: [W / 2 + p[0] * oK, H / 2 - p[1] * oK], d: z }
    return { s: [W / 2 + (f * p[0]) / z, H / 2 - (f * p[1]) / z], d: z }
  }

  const depth = new Float32Array(W * H).fill(Infinity)
  const lum = new Float32Array(W * H).fill(0)
  const hit = new Uint8Array(W * H)

  const tris = []
  ;(scene.objects || []).forEach((obj, oi) => {
    for (const t of meshOf(obj)) { t.oi = oi; tris.push(t) }
  })

  /**
   * 近平面裁剪（Sutherland–Hodgman）
   *
   * 为什么必须有：
   *   第一版的写法是「任何一个顶点在相机后面就整片丢掉」。
   *   可车厢的墙是一整块跨过摄影机的大面 —— 靠近镜头那一端必然在相机后面，
   *   于是整面墙被丢掉，画面右半边变成空白。
   *   室内场景里几乎每个大面都会跨过摄影机，所以这不是个别情况，是通例。
   */
  const NEAR = -0.05
  function clipNear(poly) {
    const out = []
    for (let i = 0; i < poly.length; i++) {
      const cur = poly[i]
      const nxt = poly[(i + 1) % poly.length]
      const curIn = cur[2] <= NEAR
      const nxtIn = nxt[2] <= NEAR
      if (curIn) out.push(cur)
      if (curIn !== nxtIn) {
        const t = (NEAR - cur[2]) / (nxt[2] - cur[2])
        out.push([cur[0] + (nxt[0] - cur[0]) * t, cur[1] + (nxt[1] - cur[1]) * t, NEAR])
      }
    }
    return out
  }

  const pw = [] // 每个三角形 → 裁剪后投影出来的一到两个小三角形
  for (const t of tris) {
    let n = norm(cross(sub(t.b, t.a), sub(t.c, t.a)))
    const viewDir = norm(sub(t.a, cam.pos))
    if (dot(n, viewDir) > 0) n = [-n[0], -n[1], -n[2]]
    const shade = Math.max(0, dot(n, LIGHT))
    let level = Math.min(255, t.gray * (AMBIENT + (1 - AMBIENT) * shade))
    // 选中高亮：把那个物体整体提亮一点，一眼知道自己在改哪个
    if (Number.isInteger(o.highlight) && t.oi === o.highlight) {
      level = Math.min(255, level * 1.35 + 30)
    }

    const A = toCam(cam, t.a)
    const B = toCam(cam, t.b)
    const C = toCam(cam, t.c)
    const poly = clipNear([A, B, C])
    if (poly.length < 3) { pw.push(null); continue }

    const pp = poly.map(proj)
    const parts = []
    for (let k = 1; k < pp.length - 1; k++) parts.push([pp[0], pp[k], pp[k + 1]])
    pw.push({ parts, level })
  }

  for (const q of pw) {
    if (!q) continue
    for (const [pa, pb, pc] of q.parts) {
      const sa = pa.s, sb = pb.s, sc = pc.s
      const ia = [pa.d], ib = [pb.d], ic = [pc.d]
      const level = q.level

      const minX = Math.max(0, Math.floor(Math.min(sa[0], sb[0], sc[0])))
      const maxX = Math.min(W - 1, Math.ceil(Math.max(sa[0], sb[0], sc[0])))
      const minY = Math.max(0, Math.floor(Math.min(sa[1], sb[1], sc[1])))
      const maxY = Math.min(H - 1, Math.ceil(Math.max(sa[1], sb[1], sc[1])))
      if (minX > maxX || minY > maxY) continue

      const d = (sb[0] - sa[0]) * (sc[1] - sa[1]) - (sc[0] - sa[0]) * (sb[1] - sa[1])
      if (Math.abs(d) < 1e-9) continue

      for (let y = minY; y <= maxY; y++) {
        for (let x = minX; x <= maxX; x++) {
          const px = x + 0.5
          const py = y + 0.5
          const w0 = ((sb[0] - px) * (sc[1] - py) - (sc[0] - px) * (sb[1] - py)) / d
          const w1 = ((sc[0] - px) * (sa[1] - py) - (sa[0] - px) * (sc[1] - py)) / d
          const w2 = 1 - w0 - w1
          if (w0 < 0 || w1 < 0 || w2 < 0) continue
          const z = w0 * ia[0] + w1 * ib[0] + w2 * ic[0]
          const idx = y * W + x
          if (z < depth[idx]) {
            depth[idx] = z
            lum[idx] = level
            hit[idx] = 1
          }
        }
      }
    }
  }

  // 输出
  const rgb = Buffer.alloc(W * H * 3)

  const putPx = (x, y, col) => {
    const xi = Math.round(x)
    const yi = Math.round(y)
    if (xi < 0 || yi < 0 || xi >= W || yi >= H) return
    const p = (yi * W + xi) * 3
    rgb[p] = col[0]
    rgb[p + 1] = col[1]
    rgb[p + 2] = col[2]
  }

  /**
   * 在三维里画一条线（做近平面裁剪 + 深度消隐）
   * 线稿模式和地面网格都用它 —— 免得两套画线的代码各错一遍。
   */
  const stroke3D = (p0, p1, col, bias, needHit) => {
    const A0 = toCam(cam, p0)
    const B0 = toCam(cam, p1)
    let A = A0
    let B = B0
    const aIn = A[2] <= NEAR
    const bIn = B[2] <= NEAR
    if (!aIn && !bIn) return
    if (!aIn) {
      const t = (NEAR - A0[2]) / (B0[2] - A0[2])
      A = [A0[0] + (B0[0] - A0[0]) * t, A0[1] + (B0[1] - A0[1]) * t, NEAR]
    } else if (!bIn) {
      const t = (NEAR - A0[2]) / (B0[2] - A0[2])
      B = [A0[0] + (B0[0] - A0[0]) * t, A0[1] + (B0[1] - A0[1]) * t, NEAR]
    }
    const pa = proj(A)
    const pb = proj(B)
    const sa = pa.s
    const sb = pb.s
    const da = pa.d
    const db = pb.d
    const len = Math.hypot(sb[0] - sa[0], sb[1] - sa[1])
    const n = Math.max(2, Math.min(3000, Math.ceil(len * 1.7)))
    const k2 = bias == null ? 1.02 : bias
    for (let k = 0; k <= n; k++) {
      const t = k / n
      const x = sa[0] + (sb[0] - sa[0]) * t
      const y = sa[1] + (sb[1] - sa[1]) * t
      const xi = Math.round(x)
      const yi = Math.round(y)
      if (xi < 0 || yi < 0 || xi >= W || yi >= H) continue
      const z = da + (db - da) * t
      const id = yi * W + xi
      // needHit：网格只该画在地面上，不该浮到画面空白处
      //   （空白处的深度是 Infinity，深度测试永远通过，网格就穿出去了）
      if (needHit && !hit[id]) continue
      if (z <= depth[id] * k2 + 0.02) putPx(x, y, col)
    }
  }

  if (mode === 'line') {
    // 纸白 + 墨线，只画「真棱」
    //
    //   第一版靠深度跳变猜轮廓 → 边丢光了。
    //   第二版画每个三角形的三条边 → 每个面上的三角剖分对角线也画出来了（一堆 X），很乱。
    //   这一版：按顶点去重收边，一个边被两个共面的三角形共享 = 剖分对角线，跳过；
    //   只在边界（一个面）或者是折痕（两个面法线差很多）时画。
    //   再配合深度缓冲做消隐。
    for (let i = 0; i < W * H; i++) {
      rgb[i * 3] = 250
      rgb[i * 3 + 1] = 248
      rgb[i * 3 + 2] = 244
    }

    const key = (p) => `${p[0].toFixed(4)},${p[1].toFixed(4)},${p[2].toFixed(4)}`
    const edges = new Map()
    for (const t of tris) {
      const n = norm(cross(sub(t.b, t.a), sub(t.c, t.a)))
      const v = [t.a, t.b, t.c]
      const k = v.map(key)
      for (let e = 0; e < 3; e++) {
        const i0 = e
        const i1 = (e + 1) % 3
        const ek = k[i0] < k[i1] ? k[i0] + '|' + k[i1] : k[i1] + '|' + k[i0]
        let rec = edges.get(ek)
        if (!rec) { rec = { p0: v[i0], p1: v[i1], normals: [] }; edges.set(ek, rec) }
        rec.normals.push(n)
      }
    }

    const INK = [46, 44, 56]
    const COS_CREASE = Math.cos((14 * Math.PI) / 180)
    for (const rec of edges.values()) {
      let drawIt = false
      if (rec.normals.length === 1) {
        drawIt = true
      } else {
        for (let i = 0; i < rec.normals.length && !drawIt; i++) {
          for (let j = i + 1; j < rec.normals.length; j++) {
            if (Math.abs(dot(rec.normals[i], rec.normals[j])) < COS_CREASE) { drawIt = true; break }
          }
        }
      }
      if (!drawIt) continue
      stroke3D(rec.p0, rec.p1, INK)
    }
  } else {
    for (let i = 0; i < W * H; i++) {
      if (!hit[i]) {
        // 背景：淡淡的灰蓝，比纯白温和
        rgb[i * 3] = 236
        rgb[i * 3 + 1] = 237
        rgb[i * 3 + 2] = 240
        continue
      }
      const v = Math.max(0, Math.min(255, lum[i]))
      rgb[i * 3] = v
      rgb[i * 3 + 1] = v
      rgb[i * 3 + 2] = Math.min(255, v + 4)
    }
  }

  // 地面网格 —— 摆东西和判断尺度用
  //   半米一格，整米那条深一点。画在 y=0 上，抬高 1 毫米免得跟地板打架。
  if (o.grid) {
    const bb = sceneBounds(scene)
    const x0 = Math.floor(bb.mn[0] - 1)
    const x1 = Math.ceil(bb.mx[0] + 1)
    const z0 = Math.floor(bb.mn[2] - 1)
    const z1 = Math.ceil(bb.mx[2] + 1)
    const yg = (bb.mn[1] > 0 ? bb.mn[1] : 0) + 0.001
    const lightCol = mode === 'line' ? [208, 206, 200] : [192, 195, 203]
    const darkCol = mode === 'line' ? [162, 160, 156] : [160, 165, 178]
    for (let x = x0; x <= x1; x += 0.5) {
      stroke3D([x, yg, z0], [x, yg, z1], Number.isInteger(x) ? darkCol : lightCol, 1.004, true)
    }
    for (let z = z0; z <= z1; z += 0.5) {
      stroke3D([x0, yg, z], [x1, yg, z], Number.isInteger(z) ? darkCol : lightCol, 1.004, true)
    }
  }

  // 立绘（billboard）—— 永远面朝镜头的一块贴图
  //
  //   用途：把人设图按真实身高贴进场景，直接看「她坐这儿合不合适」。
  //   比方块灰模准得多 —— 那是比例，这是真的那张立绘。
  //
  //   用 alpha test（透明处直接跳过），不做排序 —— 白膜不需要正确合成，
  //   只要位置和大小对。
  const texCache = (o.texCache = o.texCache || new Map())
  const loadTexture = (src) => {
    if (!src) return null
    if (texCache.has(src)) return texCache.get(src)
    let tex = null
    try {
      const p = path.isAbsolute(String(src)) ? String(src) : path.resolve(process.cwd(), String(src))
      tex = decodePNG(readFileSync(p))
      // 白底要抠掉，不然贴进场景是一块白卡
      if (o.keyWhite !== false) tex = keyWhiteBackground(tex)
    } catch { tex = null }
    texCache.set(src, tex)
    return tex
  }

  for (const obj of (scene.objects || [])) {
    if (obj.type !== 'billboard') continue
    if (mode === 'line') continue   // 线稿模式不贴立绘：彩色的，会毁掉线稿
    const tex = loadTexture(obj.src)
    if (!tex) continue
    const bh = Number(obj.h) || 1.6
    const bw = bh * (tex.w / tex.h)

    // 镜头的 right / up（up 固定世界 Y，白膜不做 roll）
    const fwd = [
      -Math.sin(cam.yaw) * Math.cos(cam.pitch),
      Math.sin(cam.pitch),
      -Math.cos(cam.yaw) * Math.cos(cam.pitch),
    ]
    const right = norm(cross(fwd, [0, 1, 0]))
    const cx = obj.pos[0]
    const cy = obj.pos[1] + bh / 2
    const cz = obj.pos[2]
    const hr = [right[0] * bw / 2, right[1] * bw / 2, right[2] * bw / 2]
    const hu = bh / 2
    const corners = [
      [cx - hr[0], cy - hu, cz - hr[2]],  // 左下
      [cx + hr[0], cy - hu, cz + hr[2]],  // 右下
      [cx + hr[0], cy + hu, cz + hr[2]],  // 右上
      [cx - hr[0], cy + hu, cz - hr[2]],  // 左上
    ]
    const uvs = [[0, 1], [1, 1], [1, 0], [0, 0]]
    const cs = corners.map((p) => toCam(cam, p))
    const ps = cs.map((p) => { const q = proj(p); return q })

    const quads = [[0, 1, 2], [0, 2, 3]]
    for (const [i0, i1, i2] of quads) {
      const sa = ps[i0].s
      const sb = ps[i1].s
      const sc = ps[i2].s
      const da = ps[i0].d
      const db = ps[i1].d
      const dc = ps[i2].d
      const ua = uvs[i0]
      const ub = uvs[i1]
      const uc = uvs[i2]
      const minX = Math.max(0, Math.floor(Math.min(sa[0], sb[0], sc[0])))
      const maxX = Math.min(W - 1, Math.ceil(Math.max(sa[0], sb[0], sc[0])))
      const minY = Math.max(0, Math.floor(Math.min(sa[1], sb[1], sc[1])))
      const maxY = Math.min(H - 1, Math.ceil(Math.max(sa[1], sb[1], sc[1])))
      if (minX > maxX || minY > maxY) continue
      const den = (sb[0] - sa[0]) * (sc[1] - sa[1]) - (sc[0] - sa[0]) * (sb[1] - sa[1])
      if (Math.abs(den) < 1e-9) continue
      for (let y = minY; y <= maxY; y++) {
        for (let x = minX; x <= maxX; x++) {
          const px = x + 0.5
          const py = y + 0.5
          const w0 = ((sb[0] - px) * (sc[1] - py) - (sc[0] - px) * (sb[1] - py)) / den
          const w1 = ((sc[0] - px) * (sa[1] - py) - (sa[0] - px) * (sc[1] - py)) / den
          const w2 = 1 - w0 - w1
          if (w0 < 0 || w1 < 0 || w2 < 0) continue
          const u = w0 * ua[0] + w1 * ub[0] + w2 * uc[0]
          const v = w0 * ua[1] + w1 * ub[1] + w2 * uc[1]
          const tx = Math.min(tex.w - 1, Math.max(0, Math.round(u * (tex.w - 1))))
          const ty = Math.min(tex.h - 1, Math.max(0, Math.round(v * (tex.h - 1))))
          const ti = (ty * tex.w + tx) * 4
          if (tex.data[ti + 3] < 110) continue     // 透明处跳过
          const z = w0 * da + w1 * db + w2 * dc
          const idx = y * W + x
          if (z < depth[idx]) {
            depth[idx] = z
            hit[idx] = 1
            rgb[idx * 3] = tex.data[ti]
            rgb[idx * 3 + 1] = tex.data[ti + 1]
            rgb[idx * 3 + 2] = tex.data[ti + 2]
          }
        }
      }
    }
  }

  // 环境光遮蔽（简易版）
  //
  //   平涂的白膜，墙角和「家具压在地板上」那圈全是平的，看不出空间。
  //   AO 让凹处变暗，形体就立起来了。
  //
  //   做法是屏幕空间的：每个像素看一圈邻居，比它明显更近的邻居越多就越暗。
  //   不是物理正确的 AO，但白膜不需要正确 —— 只需要「看得出来」。
  if (o.ao && mode !== 'line') {
    const R = Math.max(3, Math.round(Math.min(W, H) / 90))
    const dirs = [
      [R, 0], [-R, 0], [0, R], [0, -R],
      [R * 0.7, R * 0.7], [-R * 0.7, R * 0.7], [R * 0.7, -R * 0.7], [-R * 0.7, -R * 0.7],
    ].map(([dx, dy]) => [Math.round(dx), Math.round(dy)])
    const occ = new Float32Array(W * H)
    for (let y = R; y < H - R; y++) {
      for (let x = R; x < W - R; x++) {
        const i = y * W + x
        if (!hit[i]) continue
        const d0 = depth[i]
        let k = 0
        for (const [dx, dy] of dirs) {
          const j = (y + dy) * W + (x + dx)
          if (hit[j] && depth[j] < d0 * 0.90) k++
        }
        if (k) occ[i] = k / dirs.length
      }
    }
    for (let i = 0; i < W * H; i++) {
      if (!occ[i]) continue
      const f = 1 - 0.62 * occ[i]
      rgb[i * 3] = Math.round(rgb[i * 3] * f)
      rgb[i * 3 + 1] = Math.round(rgb[i * 3 + 1] * f)
      rgb[i * 3 + 2] = Math.round(rgb[i * 3 + 2] * f)
    }
  }

  return rgb
}

// ---------------------------------------------------------------- 插件

export function apply(ctx, config) {
  const cfg = { ...(config && typeof config === 'object' ? config : {}) }
  const W0 = Number(cfg.width) || 1600
  const H0 = Number(cfg.height) || 900
  const log = (m) => { try { ctx.logger?.info?.(`[model] ${m}`) } catch { /* ignore */ } }

  /**
   * 场景目录。
   *
   * 不依赖 cwd，也不强依赖 config —— 两个都试过、都不可靠：
   *   · 插件跑在 DSH 主进程里，process.cwd() 是 profile 目录，不是对话工作区
   *   · cordis.patch.yml 里给的 scenesDir 实测没传到 apply（见 list 里的诊断）
   * 所以默认放在 ~/.dsh/model-scenes，跟 world 的数据放一起，路径确定。
   * 配置里给绝对路径时以配置为准。
   */
  const root = () => {
    const home = process.env.DSH_HOME || path.join(homedir(), '.dsh')
    let dir
    if (cfg.scenesDir) {
      const raw = String(cfg.scenesDir)
      // 绝对路径照用；相对路径挂到 DSH_HOME 下面（不挂 cwd —— 插件的 cwd 是 profile 目录）
      dir = path.isAbsolute(raw) ? raw : path.join(home, raw)
    } else {
      dir = path.join(home, 'model-scenes')
    }
    try { mkdirSync(dir, { recursive: true }) } catch { /* ignore */ }
    return dir
  }

  const scenePath = (nm) => path.join(root(), `${String(nm).replace(/[^\w\u4e00-\u9fa5-]+/g, '_')}.json`)

  const EXAMPLE = {
    name: '车厢',
    objects: [
      { type: 'plane', label: '地板', pos: [0, 0, -2.4], size: [3.0, 7.2], gray: 190 },
      { type: 'box', label: '左墙', pos: [-1.50, 1.25, -2.4], size: [0.10, 2.5, 7.2], gray: 176 },
      { type: 'box', label: '右墙', pos: [1.50, 1.25, -2.4], size: [0.10, 2.5, 7.2], gray: 176 },
      { type: 'box', label: '天花板', pos: [0, 2.52, -2.4], size: [3.0, 0.08, 7.2], gray: 214 },
      { type: 'box', label: '远端墙', pos: [0, 1.25, -6.0], size: [3.0, 2.5, 0.10], gray: 168 },
      { type: 'box', label: '近端墙', pos: [0, 1.25, 0.90], size: [3.0, 2.5, 0.10], gray: 168 },
      // 对坐两排（每排三个）
      ...[0, 1, 2].flatMap((i) => {
        const x = -0.92 + i * 0.92
        const t = ['左', '中', '右'][i]
        return [
          { type: 'box', label: `座位A${t}·座面`, pos: [x, 0.22, -0.90], size: [0.72, 0.44, 0.52], gray: 150 },
          { type: 'box', label: `座位A${t}·靠背`, pos: [x, 0.68, -0.64], size: [0.72, 0.46, 0.10], gray: 150 },
          { type: 'box', label: `座位B${t}·座面`, pos: [x, 0.22, -2.60], size: [0.72, 0.44, 0.52], gray: 150 },
          { type: 'box', label: `座位B${t}·靠背`, pos: [x, 0.68, -2.86], size: [0.72, 0.46, 0.10], gray: 150 },
        ]
      }),
      // 窗：贴在墙内侧，跟墙留出 2.5cm，免得跟墙面打架（z-fighting）
      ...[-0.4, -1.9, -3.4, -4.9].flatMap((z, i) => ([
        { type: 'box', label: `窗·左${i + 1}`, pos: [-1.42, 1.55, z], size: [0.02, 0.95, 0.80], gray: 252 },
        { type: 'box', label: `窗·右${i + 1}`, pos: [1.42, 1.55, z], size: [0.02, 0.95, 0.80], gray: 252 },
      ])),
      // 顶灯
      { type: 'cyl', label: '顶灯·前', pos: [0, 2.36, -0.9], r: 0.14, h: 0.12, gray: 240 },
      { type: 'cyl', label: '顶灯·后', pos: [0, 2.36, -3.6], r: 0.14, h: 0.12, gray: 240 },
    ],
    cameras: {
      '01-三分四': { pos: [-0.75, 1.45, 0.30], yaw: -24, pitch: -6, fov: 56 },
      '02-正面': { pos: [0, 1.50, 0.55], yaw: 0, pitch: -5, fov: 52 },   // 必须在近端墙(0.85)里面
      '03-近窗': { pos: [0.50, 1.30, -0.90], yaw: 22, pitch: -2, fov: 58 },
    },
  }

  ctx.tools.register({
    name: 'model',
    description:
      '白膜预演：用方盒/平面/圆柱摆出三维空间，从指定机位出白膜图，交给画图模型上色。' +
      '能建场景和道具，不能建人。' +
      '常用流程：build{useExample:true,name} → render{camera}。' +
      'build 存场景，render 出图，list 列出，show 看场景，example 拿示例。',
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        action: {
          type: 'string',
          enum: ['example', 'build', 'render', 'list', 'show'],
          description: 'example=看示例格式 / build=存场景 / render=出图 / list=列出 / show=读场景',
        },
        name: { type: 'string', description: '场景名（build/render/show 用）' },
        useExample: {
          type: 'boolean',
          description: 'build 时直接用内置的车厢示例 —— 省掉在对话里贴一大段 JSON',
        },
        scene: {
          type: 'object',
          additionalProperties: true,
          description: '场景内容 {objects:[...]}（build 用）；不传则用 name 指向的已存场景',
        },
        camera: {
          type: 'object',
          additionalProperties: true,
          description: '机位 {pos:[x,y,z], target:[x,y,z] 或 yaw/pitch, fov}',
        },
        mode: { type: 'string', enum: ['white', 'line'], description: 'white=白膜，line=消隐线稿' },
        grid: { type: 'boolean', description: '画地面网格（半米一格）—— 摆东西和看尺度用' },
        ao: { type: 'boolean', description: '环境光遮蔽 —— 凹处变暗，形体更清楚（白膜建议开）' },
        cameras: { type: 'array', items: { type: 'object' }, description: '多机位批量出图：[{name, pos, target 或 yaw/pitch, fov}]' },
        highlight: { type: 'number', description: '高亮第几个物体（0 起），面板选中时用' },
        out: { type: 'string', description: '输出 PNG 路径（不传自动命名）' },
        width: { type: 'number' },
        height: { type: 'number' },
      },
    },
    output: {
      schema: { type: 'object', additionalProperties: true },
      render: (_a, v) => {
        const text = v && typeof v === 'object' ? v.text : ''
        return [{ type: 'text', text: String(text || '没有内容。') }]
      },
    },
    async execute(args) {
      const a = args && typeof args === 'object' ? args : {}
      const action = a.action || 'list'

      if (action === 'example') {
        // 输出压成一行 —— 缩进版的 28 个物体会把整段对话占满，那是浪费
        return {
          ok: true,
          text: '车厢示例（build 时给 useExample:true 就不用贴这段了）：\n' +
            JSON.stringify(EXAMPLE),
        }
      }

      if (action === 'list') {
        const dir = root()
        let files = []
        try { files = readdirSync(dir).filter((f) => f.endsWith('.json')) } catch { /* ignore */ }
        const cfgKeys = Object.keys(cfg).filter((k) => cfg[k] !== undefined)
        return {
          ok: true,
          text: (files.length
            ? `场景目录 ${dir}\n` + files.map((f) => '  · ' + f.replace(/\.json$/, '')).join('\n')
            : `场景目录 ${dir}（还是空的）`)
            + `\n\n配置收到：${cfgKeys.length ? cfgKeys.join(', ') : '（空 —— config 没传到 apply）'}`,
        }
      }

      if (action === 'build') {
        if (!a.name) return { ok: false, text: 'build 需要 name。' }
        const sc = a.useExample ? EXAMPLE : (a.scene || {})
        if (!Array.isArray(sc.objects) || !sc.objects.length) {
          return { ok: false, text: 'build 需要 scene.objects 数组，或者 useExample:true。' }
        }
        const p = scenePath(a.name)
        // 整个场景都写下去 —— 第一版只写了 name/objects，把机位书签丢掉了
        writeFileSync(p, JSON.stringify({ ...sc, name: a.name }, null, 1), 'utf8')
        return {
          ok: true,
          text: `存好了：${p}\n物体 ${sc.objects.length} 个。` +
            '\n下一步：action=render，给 camera。' +
            '\n（场景也可以从右侧栏「白膜」面板里看和调）',
        }
      }

      if (action === 'show') {
        const p = scenePath(a.name || '')
        if (!existsSync(p)) return { ok: false, text: `没有这个场景：${p}` }
        const sc = JSON.parse(readFileSync(p, 'utf8'))
        return {
          ok: true,
          text: `${sc.name} · ${sc.objects.length} 个物体\n` +
            sc.objects.map((o, i) =>
              `  ${i + 1}. ${(o.label || o.type || 'box').padEnd(10)} ${o.type || 'box'}  pos=${JSON.stringify(o.pos)}`).join('\n'),
        }
      }

      // 多机位批量出图
      if (action === 'renderCameras') {
        const cams = Array.isArray(a.cameras) && a.cameras.length
          ? a.cameras
          : (a.name ? (() => {
              const p2 = scenePath(a.name)
              if (!existsSync(p2)) return []
              const sc2 = JSON.parse(readFileSync(p2, 'utf8'))
              return Object.entries(sc2.cameras || {}).map(([k, v]) => ({ name: k, ...v }))
            })() : [])
        if (!cams.length) return { ok: false, text: '没有机位。给 cameras 数组，或者在场景里存机位。' }

        let sc = null
        if (a.scene && Array.isArray(a.scene.objects)) sc = { name: a.name || '临时', objects: a.scene.objects }
        else if (a.name) {
          const p2 = scenePath(a.name)
          if (!existsSync(p2)) return { ok: false, text: `没有这个场景：${p2}` }
          sc = JSON.parse(readFileSync(p2, 'utf8'))
        } else return { ok: false, text: '要 name 或 scene。' }

        const W = Math.max(200, Math.min(3000, Number(a.width) || W0))
        const H = Math.max(120, Math.min(2400, Number(a.height) || H0))
        const mode = a.mode === 'line' ? 'line' : 'white'
        // 固定目录，不用时间戳 ——
        //   第一版每次加 Date.now()，点一次「全部出图」就多一个文件夹，很快就没法看了。
        //   现在每次覆盖同一批文件，删掉书签也不会留下旧图。
        const dir = path.join(root(), `shots-${(sc.name || 'scene').replace(/[^\w\u4e00-\u9fa5-]+/g, '_')}`)
        try {
          mkdirSync(dir, { recursive: true })
          for (const f of readdirSync(dir)) {
            if (f.toLowerCase().endsWith('.png')) {
              try { unlinkSync(path.join(dir, f)) } catch { /* ignore */ }
            }
          }
        } catch { /* ignore */ }
        const out = []
        for (const c of cams) {
          const nm = String(c.name || 'cam').replace(/[^\w\u4e00-\u9fa5-]+/g, '_')
          const file = path.join(dir, `${nm}.png`)
          try {
            const rgb = render(sc, c, W, H, mode, { grid: !!a.grid, ao: !!a.ao })
            writeFileSync(file, encodePNG(W, H, rgb))
            out.push(`  ${nm}  ${file}`)
          } catch (e) {
            out.push(`  ${nm}  失败：${e && e.message}`)
          }
        }
        return { ok: true, text: `出了 ${out.length} 张，在 ${dir}\n` + out.join('\n') }
      }

      // render
      let sc = null
      if (a.scene && Array.isArray(a.scene.objects)) {
        sc = { name: a.name || '临时', objects: a.scene.objects }
      } else if (a.name) {
        const p = scenePath(a.name)
        if (!existsSync(p)) return { ok: false, text: `没有这个场景：${p}` }
        sc = JSON.parse(readFileSync(p, 'utf8'))
      } else {
        return { ok: false, text: 'render 需要 name（已存场景）或 scene（临时场景）。' }
      }
      if (!a.camera) return { ok: false, text: 'render 需要 camera。例如：camera={pos:[0,1.6,2.0], target:[0,1.2,-3], fov:50}' }

      const W = Math.max(200, Math.min(4000, Number(a.width) || W0))
      const H = Math.max(120, Math.min(3000, Number(a.height) || H0))
      const mode = a.mode === 'line' ? 'line' : 'white'

      const t0 = Date.now()
      const rgb = render(sc, a.camera, W, H, mode, { grid: !!a.grid, ao: !!a.ao, highlight: a.highlight })
      const png = encodePNG(W, H, rgb)
      const out = a.out
        ? (path.isAbsolute(a.out) ? a.out : path.join(process.cwd(), a.out))
        : path.join(root(), `render-${(sc.name || 'scene')}-${Date.now()}.png`)
      try { mkdirSync(path.dirname(out), { recursive: true }) } catch { /* ignore */ }
      writeFileSync(out, png)
      log(`出图 ${out} ${W}x${H} ${mode}`)

      return {
        ok: true,
        text: [
          `出图：${out}`,
          `${W}×${H} · ${mode} · 耗时 ${Date.now() - t0}ms`,
          '',
          '这张的用途：给画图模型的骨架 —— 空间、透视、机位都对，让它照着上色。',
          '它不是成品，也不该拿来判断观感。',
        ].join('\n'),
      }
    },
  })

  log('白膜工具已挂上（方盒 / 平面 / 圆柱 · z-buffer · 消隐线稿）')

  // ---------------------------------------------------------------- HTTP（给面板用）

  /** 面板转机位时绕着场景中心转，比让用户输 target 直观 */
  function sceneCenter(sc) {
    const bb = sceneBounds(sc)
    return [(bb.mn[0] + bb.mx[0]) / 2, (bb.mn[1] + bb.mx[1]) / 2, (bb.mn[2] + bb.mx[2]) / 2]
  }

  ctx.effect(() => {
    let dispose
    try {
      dispose = ctx.webServer.register({
        kind: 'prefix',
        path: '/dsh-model',
        handler: async (req, res) => {
          const url = new URL(req.url || '/', 'http://localhost')
          const route = url.pathname.replace(/^\/dsh-model/, '') || '/'

          const send = (code, obj) => {
            try {
              res.writeHead(code, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
              res.end(JSON.stringify(obj))
            } catch { /* 已经关了 */ }
          }

          if (route !== '/api') { send(404, { ok: false, error: '不认识的路径' }); return }
          if (req.method !== 'POST') { send(405, { ok: false, error: '只收 POST' }); return }

          let body = ''
          await new Promise((resolve) => {
            req.on('data', (c) => { body += c; if (body.length > 4_000_000) { req.destroy(); resolve() } })
            req.on('end', resolve)
            req.on('error', resolve)
          })
          let a
          try { a = JSON.parse(body || '{}') } catch { send(400, { ok: false, error: 'JSON 读不了' }); return }

          const action = a.action

          if (action === 'list') {
            let files = []
            try { files = readdirSync(root()).filter((f) => f.endsWith('.json')) } catch { /* ignore */ }
            send(200, { ok: true, scenes: files.map((f) => f.replace(/\.json$/, '')) })
            return
          }

          if (action === 'load') {
            const p = scenePath(a.name || '')
            if (!existsSync(p)) { send(200, { ok: false, error: '没有这个场景' }); return }
            const sc = JSON.parse(readFileSync(p, 'utf8'))
            send(200, { ok: true, scene: sc, center: sceneCenter(sc) })
            return
          }

          if (action === 'save') {
            if (!a.name) { send(200, { ok: false, error: '要一个名字' }); return }
            const sc = a.scene || {}
            if (!Array.isArray(sc.objects)) { send(200, { ok: false, error: 'scene.objects 不是数组' }); return }
            writeFileSync(scenePath(a.name), JSON.stringify({ ...sc, name: a.name }, null, 1), 'utf8')
            send(200, { ok: true, center: sceneCenter(sc) })
            return
          }

          if (action === 'example') {
            send(200, { ok: true, scene: EXAMPLE, center: sceneCenter(EXAMPLE) })
            return
          }

          if (action === 'render' || action === 'export') {
            const sc = a.scene
            if (!sc || !Array.isArray(sc.objects)) { send(200, { ok: false, error: '缺 scene' }); return }
            if (!a.camera) { send(200, { ok: false, error: '缺 camera' }); return }
            const W = Math.max(160, Math.min(2400, Number(a.width) || 1280))
            const H = Math.max(100, Math.min(1600, Number(a.height) || Math.round(W * 9 / 16)))
            const mode = a.mode === 'line' ? 'line' : 'white'
            let png
            try {
              png = encodePNG(W, H, render(sc, a.camera, W, H, mode, { grid: !!a.grid, ao: !!a.ao, highlight: a.highlight }))
            } catch (e) {
              send(200, { ok: false, error: '渲染失败：' + (e && e.message) })
              return
            }
            if (action === 'export') {
              const out = a.out
                ? (path.isAbsolute(a.out) ? a.out : path.join(process.cwd(), a.out))
                : path.join(root(), `白膜-${(sc.name || 'scene')}-${Date.now()}.png`)
              try {
                mkdirSync(path.dirname(out), { recursive: true })
                writeFileSync(out, png)
              } catch (e) {
                send(200, { ok: false, error: '写不进去：' + (e && e.message) })
                return
              }
              send(200, { ok: true, path: out })
              return
            }
            send(200, { ok: true, w: W, h: H, png: 'data:image/png;base64,' + png.toString('base64') })
            return
          }

          send(200, { ok: false, error: '不认识的 action：' + String(action) })
        },
      })
    } catch (e) {
      log(`HTTP 路由没挂上：${e instanceof Error ? e.message : String(e)}`)
      return () => {}
    }
    return () => { if (typeof dispose === 'function') dispose() }
  }, 'model: http')

  log('面板接口已挂上：/dsh-model/api')
}
