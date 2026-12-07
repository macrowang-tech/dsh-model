// model —— 网页半边（白膜面板）
//
// 设计前提：侧边栏很窄，做不了完整的 3D 编辑器。所以分工是：
//   我（DeepSeek）  用工具建场景、摆几何、写物体
//   你（用户）      调机位、看画面、改局部、存图
//
// 你不需要摆十二个方块 —— 那本来就该我干。
// 你要的是「转一下看哪儿、改个数、出张图」。

window.__ModuleLoader__.load({
  id: 'model',
  factory: (require) => {
    var module = { exports: {} }
    var exports = module.exports

    const React = require('react')
    const h = React.createElement
    const inject = ['slots']

    const B = '/dsh-model/api'
    const KEY = 'model'

    const S = {
      wrap: { height: '100%', overflowY: 'auto', padding: '10px 10px 26px', fontSize: 12, lineHeight: 1.55 },
      row: { display: 'flex', gap: 6, alignItems: 'center' },
      card: { borderRadius: 9, border: '1px solid rgba(0,0,0,.10)', background: 'rgba(255,255,255,.60)', padding: '8px 9px', marginBottom: 8 },
      label: { fontSize: 11, opacity: 0.66, marginBottom: 3 },
      sel: { flex: 1, minWidth: 0, padding: '5px 7px', borderRadius: 7, border: '1px solid rgba(0,0,0,.14)',
             background: 'rgba(255,255,255,.85)', font: 'inherit', fontSize: 12, color: '#1e1e2a' },
      btn: { padding: '5px 9px', borderRadius: 7, border: '1px solid rgba(0,0,0,.16)',
             background: 'rgba(255,255,255,.85)', font: 'inherit', fontSize: 12, cursor: 'pointer', color: '#1e1e2a' },
      btnOn: { padding: '5px 9px', borderRadius: 7, border: '1px solid #1e1e2a',
               background: '#1e1e2a', font: 'inherit', fontSize: 12, cursor: 'pointer', color: '#f4efe4' },
      btnSm: { padding: '3px 7px', borderRadius: 6, border: '1px solid rgba(0,0,0,.16)',
               background: 'rgba(255,255,255,.85)', font: 'inherit', fontSize: 11, cursor: 'pointer', color: '#1e1e2a' },
      num: { width: 54, padding: '3px 5px', borderRadius: 6, border: '1px solid rgba(0,0,0,.14)',
             background: 'rgba(255,255,255,.85)', font: 'inherit', fontSize: 11, textAlign: 'center', color: '#1e1e2a' },
      img: { width: '100%', display: 'block', borderRadius: 7, border: '1px solid rgba(0,0,0,.10)', background: '#eceef1' },
      objRow: { display: 'flex', gap: 6, alignItems: 'center', padding: '2px 4px', borderRadius: 5, cursor: 'pointer', fontSize: 11 },
      err: { fontSize: 11, color: '#b03a2e', marginTop: 4 },
      hint: { fontSize: 11, opacity: 0.6, marginTop: 6 },
    }

    const post = (body) =>
      fetch(B, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })
        .then((r) => r.json())

    const D2R = Math.PI / 180
    const R2D = 180 / Math.PI

    /** pos + yaw/pitch → 相机参数 */
    const camOf = (c) => ({ pos: c.pos, yaw: c.yaw, pitch: c.pitch, fov: c.fov })

    function Field({ label, value, min, max, step, onChange, unit }) {
      return h('div', { style: { marginBottom: 6 } },
        h('div', { style: { ...S.row, justifyContent: 'space-between' } },
          h('span', { style: { fontSize: 11, opacity: 0.7 } }, label),
          h('span', { style: { fontSize: 11, fontVariantNumeric: 'tabular-nums', opacity: 0.85 } },
            `${typeof value === 'number' ? value.toFixed(2) : value}${unit || ''}`),
        ),
        h('input', {
          type: 'range', min, max, step, value,
          style: { width: '100%', accentColor: '#1e1e2a' },
          onChange: (e) => onChange(Number(e.target.value)),
        }),
      )
    }

    function Panel() {
      const [scenes, setScenes] = React.useState([])
      const [name, setName] = React.useState('')
      const [scene, setScene] = React.useState(null)
      const [center, setCenter] = React.useState([0, 1.2, -2.4])
      const [cam, setCam] = React.useState({ pos: [0, 1.5, 2], yaw: 0, pitch: -6, fov: 55 })
      const [mode, setMode] = React.useState('white')
      const [W, setW] = React.useState(1280)
      const [png, setPng] = React.useState('')
      const [err, setErr] = React.useState('')
      const [sel, setSel] = React.useState(-1)
      const [grid, setGrid] = React.useState(true)
      const [ao, setAo] = React.useState(true)
      const undoRef = React.useRef([])
      const lastSnap = React.useRef(0)
      const selRef = React.useRef(-1)
      const [busy, setBusy] = React.useState(false)
      const [msg, setMsg] = React.useState('')
      const timer = React.useRef(0)

      const refreshList = React.useCallback(() => {
        post({ action: 'list' }).then((r) => {
          if (r.ok) {
            setScenes(r.scenes || [])
            if (!name && r.scenes && r.scenes.length) setName(r.scenes[0])
          }
        }).catch(() => {})
      }, [name])

      React.useEffect(() => { refreshList() }, []) // eslint-disable-line

      const load = React.useCallback((nm) => {
        if (!nm) return
        post({ action: 'load', name: nm }).then((r) => {
          if (!r.ok) { setErr(r.error || '载入失败'); return }
          setErr(''); setMsg('')
          undoRef.current = []
          setScene(r.scene)
          setCenter(r.center || [0, 1.2, -2.4])
          setSel(-1)
          const c = r.center || [0, 1.2, -2.4]
          // 默认机位：站进场景里，3/4 角。直接给「外面绕一圈」的距离是看不到东西的（墙挡住）。
          setCam({
            pos: [c[0] + 0.9, 1.5, c[2] + 3.0],
            yaw: -32,
            pitch: -7,
            fov: 55,
          })
        }).catch((e) => setErr(String(e && e.message)))
      }, [])

      // 自动重渲（防抖 260ms）—— 拖滑杆就能看，不用每次点按钮
      const doRender = React.useCallback((sc, c, md, w) => {
        if (!sc) return
        setBusy(true)
        post({ action: 'render', scene: sc, camera: camOf(c), mode: md, width: w, grid, ao, highlight: selRef.current })
          .then((r) => {
            if (r.ok) { setPng(r.png); setErr('') } else setErr(r.error || '渲染失败')
          })
          .catch((e) => setErr(String(e && e.message)))
          .finally(() => setBusy(false))
      }, [])

      React.useEffect(() => { selRef.current = sel }, [sel])

      React.useEffect(() => {
        if (!scene) return
        if (timer.current) clearTimeout(timer.current)
        timer.current = setTimeout(() => doRender(scene, cam, mode, W), 260)
        return () => { if (timer.current) clearTimeout(timer.current) }
      }, [scene, cam, mode, W, grid, ao, sel, doRender])

      const save = () => {
        if (!name || !scene) return
        setBusy(true)
        post({ action: 'save', name, scene })
          .then((r) => { setMsg(r.ok ? '已保存' : (r.error || '保存失败')); refreshList() })
          .catch((e) => setErr(String(e && e.message)))
          .finally(() => setBusy(false))
      }

      const exportPng = () => {
        if (!scene) return
        setBusy(true)
        post({ action: 'export', scene, camera: camOf(cam), mode, width: W, out: `白膜/${name}-${Date.now()}.png` })
          .then((r) => setMsg(r.ok ? `存到 ${r.path}` : (r.error || '导出失败')))
          .catch((e) => setErr(String(e && e.message)))
          .finally(() => setBusy(false))
      }

      const setPos = (i, v) => setCam((c) => { const p = [...c.pos]; p[i] = v; return { ...c, pos: p } })

      const preset = (yaw) => {
        const d = 3.0
        const yawR = yaw * D2R
        setCam((c) => ({
          ...c,
          pos: [center[0] + Math.sin(yawR) * d, 1.5, center[2] + Math.cos(yawR) * d],
          yaw,
        }))
      }

      const snap = (soft) => {
        if (!scene) return
        // soft = 改数字/拖滑杆。同一批连续修改只记一步，
        //   不然改个 1.55 会变成 4 步撤销，按一次什么都没变。
        const now = Date.now()
        if (soft && now - lastSnap.current < 700) return
        lastSnap.current = now
        undoRef.current.push(JSON.stringify(scene))
        if (undoRef.current.length > 40) undoRef.current.shift()
      }

      const undo = () => {
        const last = undoRef.current.pop()
        if (!last) { setMsg('没有可撤销的了'); return }
        try {
          const back = JSON.parse(last)
          setScene(back)
          setSel(-1)
          setMsg(`已撤销 → ${back.objects.length} 个物体（还能撤销 ${undoRef.current.length} 步）`)
        } catch { setMsg('撤销失败') }
      }

      const duplicate = (i) => {
        snap()
        setScene((sc) => {
          if (!sc) return sc
          const src = sc.objects[i]
          if (!src) return sc
          const cp = JSON.parse(JSON.stringify(src))
          cp.pos = [cp.pos[0] + 0.5, cp.pos[1], cp.pos[2]]
          const objects = [...sc.objects, cp]
          setSel(objects.length - 1)
          return { ...sc, objects }
        })
      }

      // 机位书签 —— 27 个镜头要存 27 个机位，靠这个
      const saveCam = () => {
        if (!scene) return
        snap()
        setScene((sc) => {
          const cs = { ...(sc.cameras || {}) }
          let i = Object.keys(cs).length + 1
          let nm = `机位${i}`
          while (cs[nm]) { i++; nm = `机位${i}` }
          cs[nm] = { pos: cam.pos, yaw: cam.yaw, pitch: cam.pitch, fov: cam.fov }
          return { ...sc, cameras: cs }
        })
        setMsg('机位存好了（点「存」才会写进文件）')
      }

      const applyCam = (c) => setCam({ pos: c.pos, yaw: c.yaw, pitch: c.pitch, fov: c.fov })

      const delCam = (nm) => {
        snap()
        setScene((sc) => {
          const cs = { ...(sc.cameras || {}) }
          delete cs[nm]
          return { ...sc, cameras: cs }
        })
      }

      const renderAll = () => {
        if (!scene) return
        const cams = Object.entries(scene.cameras || {})
        if (!cams.length) { setMsg('先存几个机位'); return }
        setBusy(true)
        post({
          action: 'renderCameras', scene,
          cameras: cams.map(([n, c]) => ({ name: n, ...c })),
          mode, grid, ao, width: W,
        })
          .then((r) => setMsg(r.ok ? r.text.split('\n')[0] : (r.error || '批量出图失败')))
          .catch((e) => setErr(String(e && e.message)))
          .finally(() => setBusy(false))
      }

      const setObj = (i, patch) => {
        snap(true)
        setScene((s) => {
          if (!s) return s
          const objects = s.objects.map((o, k) => (k === i ? { ...o, ...patch } : o))
          return { ...s, objects }
        })
      }

      const addObj = (type) => {
        snap()
        setScene((s) => {
          const base = s || { name: name || '未命名', objects: [] }
          // 用查表，不用嵌套三元 —— 上一版的三元漏了 person，
          // 按「+人物」出来的是一个方块，害人以为人形没做出来。
          const MAKERS = {
            cyl: () => ({ type: 'cyl', pos: [0, 1, center[2]], r: 0.3, h: 1, gray: 200 }),
            plane: () => ({ type: 'plane', pos: [0, 0, center[2]], size: [4, 4], gray: 200 }),
            person: () => ({ type: 'person', pos: [0, 0, center[2]], h: 1.6, gray: 200 }),
            box: () => ({ type: 'box', pos: [0, 1, center[2]], size: [1, 1, 1], gray: 200 }),
          }
          const o = (MAKERS[type] || MAKERS.box)()
          const objects = [...(base.objects || []), o]
          setSel(objects.length - 1)
          return { ...base, objects }
        })
      }

      const delObj = (i) => {
        snap()
        setScene((s) => {
          if (!s) return s
          setSel(-1)
          return { ...s, objects: s.objects.filter((_, k) => k !== i) }
        })
      }

      const cur = scene && sel >= 0 ? scene.objects[sel] : null

      return h('div', { style: S.wrap },
        // 场景
        h('div', { style: S.card },
          h('div', { style: S.row },
            h('select', {
              style: S.sel, value: name,
              onChange: (e) => { setName(e.target.value); load(e.target.value) },
            },
              h('option', { value: '' }, scenes.length ? '选一个场景' : '（还没有场景）'),
              ...scenes.map((s) => h('option', { key: s, value: s }, s)),
            ),
            h('button', { style: S.btn, onClick: save, disabled: busy }, '存'),
            h('button', { style: S.btn, onClick: () => load(name), disabled: busy }, '刷新'),
            h('button', {
              style: S.btn,
              onClick: () => post({ action: 'example' }).then((r) => {
                if (!r.ok) return
                setName((n) => n || '车厢')
                undoRef.current = []
                setScene(r.scene); setCenter(r.center); setSel(-1)
              }),
            }, '示例'),
          ),
          msg ? h('div', { style: { fontSize: 11, opacity: 0.75, marginTop: 5 } }, msg) : null,
          err ? h('div', { style: S.err }, err) : null,
        ),

        // 预览
        png
          ? h('img', { src: png, style: S.img, alt: '' })
          : h('div', { style: { ...S.img, height: 150, display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: 11, opacity: 0.5 } },
              scene ? '渲染中…' : '先选一个场景'),

        // 模式 + 尺寸
        h('div', { style: { ...S.row, marginTop: 8, marginBottom: 8 } },
          h('button', { style: mode === 'white' ? S.btnOn : S.btn, onClick: () => setMode('white') }, '白膜'),
          h('button', { style: mode === 'line' ? S.btnOn : S.btn, onClick: () => setMode('line') }, '线稿'),
          h('span', { style: { flex: 1 } }),
          h('span', { style: S.label }, '宽'),
          h('input', {
            style: S.num, type: 'number', min: 320, max: 2400, step: 80, value: W,
            onChange: (e) => setW(Math.max(320, Math.min(2400, Number(e.target.value) || 1280))),
          }),
        ),

        // 机位
        h('div', { style: S.card },
          h('div', { style: { ...S.label, marginBottom: 6 } }, '机位（拖动就能看）'),
          Field({ label: '左右 X', value: cam.pos[0], min: center[0] - 8, max: center[0] + 8, step: 0.05, onChange: (v) => setPos(0, v) }),
          Field({ label: '高度 Y', value: cam.pos[1], min: 0.2, max: 4, step: 0.05, onChange: (v) => setPos(1, v) }),
          Field({ label: '前后 Z', value: cam.pos[2], min: center[2] - 8, max: center[2] + 8, step: 0.05, onChange: (v) => setPos(2, v) }),
          Field({ label: '朝向', value: cam.yaw, min: -180, max: 180, step: 1, onChange: (v) => setCam((c) => ({ ...c, yaw: v })), unit: '°' }),
          Field({ label: '俯仰', value: cam.pitch, min: -60, max: 30, step: 1, onChange: (v) => setCam((c) => ({ ...c, pitch: v })), unit: '°' }),
          Field({ label: '视角', value: cam.fov, min: 28, max: 90, step: 1, onChange: (v) => setCam((c) => ({ ...c, fov: v })), unit: '°' }),
          h('div', { style: { ...S.row, marginTop: 6, flexWrap: 'wrap' } },
            ...[['正面', 0], ['3/4', -32], ['左侧', -90], ['右侧', 90], ['背面', 180]].map(([t, y]) =>
              h('button', { key: t, style: S.btnSm, onClick: () => preset(y) }, t)),
          ),
          // 机位书签
          h('div', { style: { ...S.row, marginTop: 8, paddingTop: 7, borderTop: '1px dashed rgba(0,0,0,.14)' } },
            h('span', { style: { ...S.label, marginBottom: 0 } },
              `书签 ${scene && scene.cameras ? Object.keys(scene.cameras).length : 0}`),
            h('span', { style: { flex: 1 } }),
            h('button', { style: S.btnSm, onClick: saveCam, disabled: !scene }, '存当前机位'),
            h('button', { style: S.btnSm, onClick: renderAll, disabled: busy || !scene }, '全部出图'),
          ),
          scene && scene.cameras && Object.keys(scene.cameras).length
            ? h('div', { style: { maxHeight: 110, overflowY: 'auto', marginTop: 4 } },
                ...Object.entries(scene.cameras).map(([nm, c]) =>
                  h('div', { key: nm, style: { ...S.objRow } },
                    h('span', {
                      style: { flex: 1, cursor: 'pointer' },
                      onClick: () => applyCam(c),
                    }, nm),
                    h('button', { style: S.btnSm, onClick: () => applyCam(c) }, '用'),
                    h('button', { style: { ...S.btnSm, color: '#b03a2e' }, onClick: () => delCam(nm) }, '×'),
                  ),
                ),
              )
            : null,
        ),

        // 物体
        h('div', { style: S.card },
          h('div', { style: { ...S.row, marginBottom: 5 } },
            h('span', { style: { ...S.label, marginBottom: 0 } }, `物体 ${scene ? scene.objects.length : 0}`),
            h('span', { style: { flex: 1 } }),
            h('button', { style: S.btnSm, onClick: () => addObj('box') }, '+方块'),
            h('button', { style: S.btnSm, onClick: () => addObj('plane') }, '+平面'),
            h('button', { style: S.btnSm, onClick: () => addObj('cyl') }, '+圆柱'),
            h('button', {
              style: { ...S.btnSm, background: '#fdf6e3' },
              title: '放一个 1.6 米的灰模，用来核对人和家具的比例',
              onClick: () => addObj('person'),
            }, '+人物'),
          ),
          h('div', { style: { ...S.row, marginBottom: 5 } },
            h('label', { style: { ...S.row, fontSize: 11, opacity: 0.8, cursor: 'pointer' } },
              h('input', { type: 'checkbox', checked: grid, onChange: (e) => setGrid(e.target.checked) }),
              h('span', null, '地面网格'),
            ),
            h('label', { style: { ...S.row, fontSize: 11, opacity: 0.8, cursor: 'pointer', marginLeft: 10 } },
              h('input', { type: 'checkbox', checked: ao, onChange: (e) => setAo(e.target.checked) }),
              h('span', null, 'AO'),
            ),
            h('span', { style: { flex: 1 } }),
            h('button', { style: S.btnSm, onClick: undo },
              undoRef.current.length ? `撤销 (${undoRef.current.length})` : '撤销'),
          ),
          scene
            ? h('div', { style: { maxHeight: 190, overflowY: 'auto' } },
                ...scene.objects.map((o, i) =>
                  h('div', {
                    key: i,
                    style: { ...S.objRow, background: i === sel ? 'rgba(30,30,42,.10)' : 'transparent' },
                    onClick: () => setSel(i === sel ? -1 : i),
                  },
                    h('span', { style: { width: 16, opacity: 0.5 } }, String(i + 1)),
                    h('span', { style: { width: 42, opacity: 0.7 } }, o.type || 'box'),
                    h('span', { style: { flex: 1, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } },
                      o.label ? `${o.label}` : `(${o.pos.map((v) => v.toFixed(1)).join(', ')})`),
                  ),
                ),
              )
            : null,
          cur
            ? h('div', { style: { marginTop: 7, paddingTop: 7, borderTop: '1px dashed rgba(0,0,0,.14)' } },
                h('div', { style: { ...S.label } }, `选中：${cur.type || 'box'} #${sel + 1}`),
                h('div', { style: { ...S.row, marginBottom: 4 } },
                  h('span', { style: { width: 26, fontSize: 11, opacity: 0.7 } }, '名字'),
                  h('input', {
                    style: { ...S.num, width: 'auto', flex: 1, textAlign: 'left' }, type: 'text',
                    placeholder: '比如：左墙 / 坐垫',
                    value: cur.label || '',
                    onChange: (e2) => setObj(sel, { label: e2.target.value }),
                  }),
                ),
                h('div', { style: { ...S.row, marginBottom: 4 } },
                  h('span', { style: { width: 26, fontSize: 11, opacity: 0.7 } }, '位置'),
                  ...[0, 1, 2].map((i) => h('input', {
                    key: i, style: S.num, type: 'number', step: 0.05, value: cur.pos[i],
                    onChange: (e) => { const p = [...cur.pos]; p[i] = Number(e.target.value); setObj(sel, { pos: p }) },
                  })),
                ),
                cur.type === 'cyl'
                  ? h('div', { style: { ...S.row, marginBottom: 4 } },
                      h('span', { style: { width: 26, fontSize: 11, opacity: 0.7 } }, '半径'),
                      h('input', {
                        style: S.num, type: 'number', step: 0.05, value: cur.r || 0.3,
                        onChange: (e) => setObj(sel, { r: Number(e.target.value) }),
                      }),
                      h('span', { style: { fontSize: 11, opacity: 0.7 } }, '高'),
                      h('input', {
                        style: S.num, type: 'number', step: 0.05, value: cur.h || 1,
                        onChange: (e) => setObj(sel, { h: Number(e.target.value) }),
                      }),
                    )
                  : cur.type === 'person'
                    ? h('div', { style: { ...S.row, marginBottom: 4 } },
                        h('span', { style: { width: 26, fontSize: 11, opacity: 0.7 } }, '身高'),
                        h('input', {
                          style: S.num, type: 'number', step: 0.01, min: 0.5, max: 2.2,
                          value: cur.h || 1.6,
                          onChange: (e) => setObj(sel, { h: Number(e.target.value) }),
                        }),
                        h('span', { style: { fontSize: 11, opacity: 0.6 } }, '米'),
                      )
                    : h('div', { style: { ...S.row, marginBottom: 4 } },
                        h('span', { style: { width: 26, fontSize: 11, opacity: 0.7 } }, '尺寸'),
                        ...(cur.size || [1, 1, 1]).map((v, i) => h('input', {
                          key: i, style: S.num, type: 'number', step: 0.05, value: v,
                          onChange: (e) => { const s = [...(cur.size || [1, 1, 1])]; s[i] = Number(e.target.value); setObj(sel, { size: s }) },
                        })),
                      ),
                h('div', { style: { ...S.row } },
                  h('span', { style: { fontSize: 11, opacity: 0.7 } }, '灰度'),
                  h('input', {
                    style: { ...S.num, width: 46 }, type: 'number', min: 0, max: 255, step: 4,
                    value: cur.gray == null ? 208 : cur.gray,
                    onChange: (e) => setObj(sel, { gray: Number(e.target.value) }),
                  }),
                  h('span', { style: { flex: 1 } }),
                  h('button', { style: S.btnSm, onClick: () => duplicate(sel) }, '复制'),
                  h('button', { style: { ...S.btnSm, color: '#b03a2e' }, onClick: () => delObj(sel) }, '删除'),
                ),
              )
            : null,
        ),

        h('button', { style: { ...S.btn, width: '100%' }, onClick: exportPng, disabled: busy || !scene }, '导出 PNG'),

        h('div', { style: S.hint },
          '这面板是给你调机位看的。摆几何、搭场景交给 DeepSeek —— 你说「加一面墙」「把座位挪近」，比在这里点十二个方块快。'),
      )
    }

    function Title() { return h('span', { style: { fontSize: 12 } }, '白膜') }

    function apply(ctx) {
      ctx.effect(() => ctx.slots.inject('sidebar.right.pane.tab', () => {
        let disposed = false
        let poll = 0
        let offTab = null
        let offBody = null
        let offTitle = null

        const cleanup = () => {
          disposed = true
          if (poll) { try { clearTimeout(poll) } catch { /* ignore */ } poll = 0 }
          for (const fn of [offBody, offTitle, offTab]) {
            if (typeof fn === 'function') { try { fn() } catch { /* ignore */ } }
          }
          offTab = offBody = offTitle = null
        }

        const attempt = () => {
          if (disposed) return
          const tabs = typeof ctx.get === 'function' ? ctx.get('sidebarRightTabs') : null
          if (!tabs || typeof tabs.register !== 'function') { poll = setTimeout(attempt, 250); return }
          try {
            offTab = tabs.register({
              id: KEY, kind: KEY, keepMounted: true,
              title: () => '白膜',
              guide: [{ id: 'model', order: 135, title: () => '白膜 · 预演', description: () => '摆三维空间、换机位、出白膜图给画图模型上色' }],
            })
            offBody = ctx.slots.register({ name: 'sidebar.right.pane.tab', key: KEY }, Panel)
            offTitle = ctx.slots.register({ name: 'sidebar.right.pane.tab.title', key: KEY }, Title)
          } catch { /* 注册被拒就安静放弃 */ }
        }

        attempt()
        return cleanup
      }), 'model: sidebar tab')
    }

    exports.apply = apply
    exports.inject = inject
    return module.exports
  },
})
