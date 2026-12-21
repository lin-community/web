// Zero-dependency native ESM host bridge for `lin-community/web`.
// Supports both Lin `js-none` and `wasm32-none` outputs.

const td = new TextDecoder()
const te = new TextEncoder()

/** @type {Map<string, (payload: string) => any>} */
const globalHostFuncs = new Map()

/**
 * Registers a global JavaScript interop handler callable from Lin via `web.interop.CallJs(name, payload)`.
 * @param {string} name
 * @param {(payload: string) => any} fn
 */
export function registerHostFunc(name, fn) {
  globalHostFuncs.set(String(name), fn)
}

/**
 * Unregisters a global JavaScript interop handler.
 * @param {string} name
 */
export function unregisterHostFunc(name) {
  globalHostFuncs.delete(String(name))
}

/**
 * Creates a self-contained Web API host bridge with Handle tables and linear-memory codecs.
 * @param {{ document?: Document, window?: Window, root?: Element | null }} [options]
 */
export function createWebBridge(options = {}) {
  const win = options.window ?? globalThis.window ?? globalThis
  const doc = options.document ?? globalThis.document ?? null

  /** @type {any} */
  let mod = null
  /** @type {Uint8Array[]} */
  const staged = [new Uint8Array(0), new Uint8Array(0), new Uint8Array(0)]
  /** @type {number[]} */
  let stagedIds = []

  let nextNodeId = 1
  /** @type {Map<number, Node>} */
  const nodes = new Map()
  /** @type {WeakMap<Node, number>} */
  const nodeToId = new WeakMap()
  const preserved = new WeakSet()

  /** @type {Map<number, { node: EventTarget, eventType: string, fn: EventListener }>} */
  const listeners = new Map()
  /** @type {Map<number, ResizeObserver>} */
  const resizeObservers = new Map()
  /** @type {Map<number, IntersectionObserver>} */
  const intersectionObservers = new Map()
  /** @type {number[]} */
  let stagedRect = [0, 0, 0, 0]
  /** @type {number[]} */
  let stagedEventNums = [0, 0]
  /** @type {number[]} */
  let stagedEventInts = [0, 0]
  let currentEvent = null
  const offsetAnimations = new WeakMap()
  /** @type {Map<number, any>} */
  const timers = new Map()
  /** @type {Map<number, number>} */
  const rafs = new Map()
  /** @type {Map<number, EventListener>} */
  const hashListeners = new Map()
  /** @type {Map<number, EventListener>} */
  const popStateListeners = new Map()
  /** @type {Map<number, { mql: MediaQueryList, fn: EventListener }>} */
  const mediaListeners = new Map()
  let cachedClipboard = ''

  let nextCanvasId = 1
  /** @type {Map<number, CanvasRenderingContext2D>} */
  const canvasCtxs = new Map()

  /** @type {Map<number, AbortController>} */
  const fetches = new Map()

  /** @type {Map<number, WebSocket>} */
  const sockets = new Map()

  /** @type {Map<string, (payload: string) => any>} */
  const hostFuncs = new Map()

  let nextAudioCtxId = 1
  let nextAudioNodeId = 1
  /** @type {Map<number, AudioContext>} */
  const audioCtxs = new Map()
  /** @type {Map<number, AudioNode>} */
  const audioNodes = new Map()

  function getU8() {
    if (!mod) throw new Error('[lin-web] bridge is not attached to a Lin module yet')
    if (mod.u8 instanceof Uint8Array) return mod.u8
    const mem = mod.memory
    if (!mem) throw new Error('[lin-web] attached module does not export memory/u8')
    const buf = mem instanceof ArrayBuffer ? mem : mem.buffer
    return new Uint8Array(buf)
  }

  function readStr(ptr, len) {
    const n = Number(len)
    if (n <= 0) return ''
    const start = Number(ptr)
    return td.decode(getU8().subarray(start, start + n))
  }

  function stageStr(slot, str) {
    const bytes = te.encode(str ?? '')
    staged[slot] = bytes
    return bytes.byteLength
  }

  function internNode(node) {
    if (!node) return 0
    const existing = nodeToId.get(node)
    if (existing !== undefined) return existing
    const id = nextNodeId++
    nodes.set(id, node)
    nodeToId.set(node, id)
    return id
  }

  function getNode(id) {
    return nodes.get(Number(id)) ?? null
  }

  function getBody() {
    return options.root ?? (doc ? doc.body : null)
  }

  const imports = {
    // --- Linear memory string staging ---
    __lin_web_copy_staged(slot, dstPtr, len) {
      const idx = Number(slot)
      const bytes = staged[idx]
      const n = Number(len)
      if (!bytes || n <= 0) return
      getU8().set(bytes.subarray(0, n), Number(dstPtr))
      // Release large staged buffers immediately after copy to avoid retaining multi-MB responses.
      if (bytes.byteLength > 65536) {
        staged[idx] = new Uint8Array(0)
      }
    },

    // --- DOM ---
    __lin_web_dom_body() {
      return internNode(getBody())
    },

    __lin_web_dom_head() {
      return internNode(doc ? doc.head : null)
    },

    __lin_web_dom_get_by_id(ptr, len) {
      if (!doc || typeof doc.getElementById !== 'function') return 0
      return internNode(doc.getElementById(readStr(ptr, len)))
    },

    __lin_web_dom_query(ptr, len) {
      if (!doc) return 0
      const sel = readStr(ptr, len)
      return internNode(doc.querySelector(sel))
    },

    __lin_web_dom_query_all(rootId, ptr, len) {
      const root = getNode(rootId) ?? getBody()
      if (!root || typeof root.querySelectorAll !== 'function') {
        stagedIds = []
        return 0
      }
      const sel = readStr(ptr, len)
      const list = root.querySelectorAll(sel)
      stagedIds = []
      for (const el of list) stagedIds.push(internNode(el))
      return stagedIds.length
    },

    __lin_web_dom_list_get(idx) {
      return stagedIds[Number(idx)] ?? 0
    },

    __lin_web_dom_create_element(ptr, len) {
      if (!doc) return 0
      return internNode(doc.createElement(readStr(ptr, len)))
    },

    __lin_web_dom_create_text(ptr, len) {
      if (!doc) return 0
      return internNode(doc.createTextNode(readStr(ptr, len)))
    },

    __lin_web_dom_create_comment(ptr, len) {
      if (!doc) return 0
      return internNode(doc.createComment(readStr(ptr, len)))
    },

    __lin_web_dom_create_fragment() {
      if (!doc) return 0
      return internNode(doc.createDocumentFragment())
    },

    __lin_web_dom_append_child(parentId, childId) {
      const p = getNode(parentId)
      const c = getNode(childId)
      if (p && c) p.appendChild(c)
    },

    __lin_web_dom_insert_before(parentId, childId, anchorId) {
      const p = getNode(parentId)
      const c = getNode(childId)
      const a = anchorId ? getNode(anchorId) : null
      if (p && c) p.insertBefore(c, a)
    },

    __lin_web_dom_remove_child(parentId, childId) {
      const p = getNode(parentId)
      const c = getNode(childId)
      if (p && c && c.parentNode === p) p.removeChild(c)
    },

    __lin_web_dom_remove_node(nodeId) {
      const n = getNode(nodeId)
      if (n && n.parentNode) n.parentNode.removeChild(n)
    },

    __lin_web_dom_preserve_tree(nodeId, preserve) {
      const n = getNode(nodeId)
      if (!n) return
      if (preserve) preserved.add(n)
      else preserved.delete(n)
    },

    __lin_web_dom_dispose_tree(nodeId) {
      const root = getNode(nodeId)
      if (!root || root === doc?.body || root === doc?.head || root === doc?.documentElement) return
      root.parentNode?.removeChild(root)
      const stack = [root]
      while (stack.length) {
        const n = stack.pop()
        if (preserved.has(n)) {
          n.parentNode?.removeChild(n)
          continue
        }
        for (const child of n.childNodes) stack.push(child)
        offsetAnimations.get(n)?.cancel()
        nodes.delete(nodeToId.get(n))
        nodeToId.delete(n)
      }
    },

    __lin_web_dom_node_count() {
      return nodes.size
    },

    __lin_web_dom_clear_children(parentId) {
      const p = getNode(parentId)
      if (!p) return
      while (p.firstChild) p.removeChild(p.firstChild)
    },

    __lin_web_dom_parent_node(nodeId) {
      const n = getNode(nodeId)
      return n ? internNode(n.parentNode) : 0
    },

    __lin_web_dom_first_child(nodeId) {
      const n = getNode(nodeId)
      return n ? internNode(n.firstChild) : 0
    },

    __lin_web_dom_next_sibling(nodeId) {
      const n = getNode(nodeId)
      return n ? internNode(n.nextSibling) : 0
    },

    __lin_web_dom_children(nodeId) {
      const n = getNode(nodeId)
      stagedIds = []
      if (n && n.childNodes) {
        for (const c of n.childNodes) stagedIds.push(internNode(c))
      }
      return stagedIds.length
    },

    __lin_web_dom_set_text(nodeId, ptr, len) {
      const n = getNode(nodeId)
      if (!n) return
      const text = readStr(ptr, len)
      if (n.nodeType === 3 || n.nodeType === 8) {
        n.nodeValue = text
      } else {
        n.textContent = text
      }
    },

    __lin_web_dom_get_text(nodeId) {
      const n = getNode(nodeId)
      if (!n) return 0
      const text = (n.nodeType === 3 || n.nodeType === 8) ? (n.nodeValue ?? '') : (n.textContent ?? '')
      return stageStr(0, text)
    },

    __lin_web_dom_set_attr(nodeId, nPtr, nLen, vPtr, vLen) {
      const el = getNode(nodeId)
      if (!el || typeof el.setAttribute !== 'function') return
      const name = readStr(nPtr, nLen)
      const val = readStr(vPtr, vLen)
      el.setAttribute(name, val)
      if (name === 'value' && 'value' in el) el.value = val
      if (name === 'checked' && 'checked' in el) el.checked = val !== 'false'
      if (name === 'disabled' && 'disabled' in el) el.disabled = val !== 'false'
    },

    __lin_web_dom_get_attr(nodeId, nPtr, nLen) {
      const el = getNode(nodeId)
      if (!el || typeof el.getAttribute !== 'function') return -1
      const v = el.getAttribute(readStr(nPtr, nLen))
      if (v === null) return -1
      return stageStr(0, v)
    },

    __lin_web_dom_remove_attr(nodeId, nPtr, nLen) {
      const el = getNode(nodeId)
      if (!el || typeof el.removeAttribute !== 'function') return
      const name = readStr(nPtr, nLen)
      el.removeAttribute(name)
      if (name === 'checked' && 'checked' in el) el.checked = false
      if (name === 'disabled' && 'disabled' in el) el.disabled = false
    },

    __lin_web_dom_has_attr(nodeId, nPtr, nLen) {
      const el = getNode(nodeId)
      if (!el || typeof el.hasAttribute !== 'function') return 0
      return el.hasAttribute(readStr(nPtr, nLen)) ? 1 : 0
    },

    __lin_web_dom_add_class(nodeId, ptr, len) {
      const el = getNode(nodeId)
      const cls = readStr(ptr, len).trim()
      if (el && el.classList && cls) el.classList.add(cls)
    },

    __lin_web_dom_remove_class(nodeId, ptr, len) {
      const el = getNode(nodeId)
      const cls = readStr(ptr, len).trim()
      if (el && el.classList && cls) el.classList.remove(cls)
    },

    __lin_web_dom_has_class(nodeId, ptr, len) {
      const el = getNode(nodeId)
      const cls = readStr(ptr, len).trim()
      if (!el || !el.classList || !cls) return 0
      return el.classList.contains(cls) ? 1 : 0
    },

    __lin_web_dom_set_style(nodeId, pPtr, pLen, vPtr, vLen) {
      const el = getNode(nodeId)
      if (!el || !el.style) return
      const prop = readStr(pPtr, pLen)
      const val = readStr(vPtr, vLen)
      if (val === '') el.style.removeProperty(prop)
      else el.style.setProperty(prop, val)
    },

    __lin_web_dom_get_style(nodeId, pPtr, pLen) {
      const el = getNode(nodeId)
      if (!el || !el.style) return -1
      const v = el.style.getPropertyValue(readStr(pPtr, pLen))
      if (!v) return -1
      return stageStr(0, v)
    },

    __lin_web_dom_remove_style(nodeId, pPtr, pLen) {
      const el = getNode(nodeId)
      if (el && el.style) el.style.removeProperty(readStr(pPtr, pLen))
    },

    __lin_web_dom_set_value(nodeId, ptr, len) {
      const el = getNode(nodeId)
      if (el && 'value' in el) el.value = readStr(ptr, len)
    },

    __lin_web_dom_get_value(nodeId) {
      const el = getNode(nodeId)
      return stageStr(0, (el && 'value' in el) ? String(el.value ?? '') : '')
    },

    __lin_web_dom_set_checked(nodeId, checked) {
      const el = getNode(nodeId)
      if (el && 'checked' in el) el.checked = Boolean(checked)
    },

    __lin_web_dom_get_checked(nodeId) {
      const el = getNode(nodeId)
      return (el && 'checked' in el && el.checked) ? 1 : 0
    },

    __lin_web_dom_set_disabled(nodeId, disabled) {
      const el = getNode(nodeId)
      if (el && 'disabled' in el) el.disabled = Boolean(disabled)
    },

    __lin_web_dom_get_disabled(nodeId) {
      const el = getNode(nodeId)
      return (el && 'disabled' in el && el.disabled) ? 1 : 0
    },

    __lin_web_dom_focus(nodeId) {
      const el = getNode(nodeId)
      if (el && typeof el.focus === 'function') el.focus()
    },

    __lin_web_dom_blur(nodeId) {
      const el = getNode(nodeId)
      if (el && typeof el.blur === 'function') el.blur()
    },

    __lin_web_dom_event_num(idx) {
      return stagedEventNums[Number(idx)] ?? 0
    },

    __lin_web_dom_active_element() {
      return internNode(doc?.activeElement ?? getBody())
    },

    __lin_web_dom_prevent_default() {
      currentEvent?.preventDefault()
    },

    __lin_web_dom_default_prevented() {
      return currentEvent?.defaultPrevented ? 1 : 0
    },

    __lin_web_dom_set_pointer_capture(nodeId, pointerId) {
      const node = getNode(nodeId)
      if (!node?.setPointerCapture) return 0
      try {
        node.setPointerCapture(pointerId)
        return node.hasPointerCapture(pointerId) ? 1 : 0
      } catch (err) {
        // The pointer may already be inactive or the node disconnected.
        if (err.name === 'NotFoundError' || err.name === 'InvalidStateError') return 0
        throw err
      }
    },

    __lin_web_dom_has_pointer_capture(nodeId, pointerId) {
      return getNode(nodeId)?.hasPointerCapture?.(pointerId) ? 1 : 0
    },

    __lin_web_dom_release_pointer_capture(nodeId, pointerId) {
      const node = getNode(nodeId)
      if (node?.hasPointerCapture?.(pointerId)) node.releasePointerCapture(pointerId)
    },

    __lin_web_dom_animate_offset(nodeId, dx, dy, duration) {
      const node = getNode(nodeId)
      if (!node?.animate) return
      offsetAnimations.get(node)?.cancel()
      if (duration <= 0 || (!dx && !dy) || win.matchMedia?.('(prefers-reduced-motion: reduce)').matches) return
      const anim = node.animate([{ translate: `${dx}px ${dy}px` }, { translate: '0 0' }], {
        duration, easing: 'cubic-bezier(.2,.75,.25,1)'
      })
      offsetAnimations.set(node, anim)
    },

    __lin_web_dom_event_int(idx) {
      return stagedEventInts[Number(idx)] ?? 0
    },

    __lin_web_dom_listen(nodeId, tPtr, tLen, listenerId, preventDefault, stopPropagation) {
      const node = getNode(nodeId)
      if (!node || typeof node.addEventListener !== 'function') return
      const eventType = readStr(tPtr, tLen)
      const lid = Number(listenerId)
      const doPrevent = Boolean(preventDefault) || eventType === 'submit'
      const doStop = Boolean(stopPropagation)
      const fn = (e) => {
        if (doPrevent && typeof e.preventDefault === 'function') {
          e.preventDefault()
        }
        if (doStop && typeof e.stopPropagation === 'function') {
          e.stopPropagation()
        }
        if (!mod || typeof mod.__lin_web_dispatch_event !== 'function') return
        const target = e.target
        const targetId = internNode(target)
        const valStr = (target && typeof target.value === 'string') ? target.value : ''
        const checked = (target && typeof target.checked === 'boolean' && target.checked) ? 1 : 0
        const keyStr = typeof e.key === 'string' ? e.key : ''
        stagedEventNums = [
          typeof e.clientX === 'number' ? e.clientX : 0,
          typeof e.clientY === 'number' ? e.clientY : 0
        ]
        const mods = (e.ctrlKey ? 1 : 0) | (e.shiftKey ? 2 : 0) | (e.altKey ? 4 : 0) | (e.metaKey ? 8 : 0)
        const flags = (e.isPrimary === false ? 1 : 0) | (e.repeat ? 2 : 0) | (e.isComposing ? 4 : 0)
        stagedEventInts = [e.button ?? 0, mods, e.pointerId ?? 0, flags, stageStr(3, e.pointerType ?? '')]
        const valLen = stageStr(0, valStr)
        const keyLen = stageStr(1, keyStr)
        const typeLen = stageStr(2, e.type || eventType)
        const outer = currentEvent
        currentEvent = e
        try {
          mod.__lin_web_dispatch_event(lid, targetId, checked, valLen, keyLen, typeLen)
        } finally {
          currentEvent = outer
        }
      }
      listeners.set(lid, { node, eventType, fn })
      node.addEventListener(eventType, fn)
    },

    __lin_web_dom_unlisten(listenerId) {
      const lid = Number(listenerId)
      const entry = listeners.get(lid)
      if (!entry) return
      entry.node.removeEventListener(entry.eventType, entry.fn)
      listeners.delete(lid)
    },

    __lin_web_dom_to_html(nodeId) {
      const n = getNode(nodeId)
      if (!n) return 0
      if (n.nodeType === 1) return stageStr(0, n.outerHTML ?? '')
      if (n.nodeType === 3) return stageStr(0, n.nodeValue ?? '')
      if (n.nodeType === 8) return stageStr(0, `<!--${n.nodeValue ?? ''}-->`)
      return 0
    },

    __lin_web_dom_inner_html(nodeId) {
      const n = getNode(nodeId)
      if (!n || n.nodeType !== 1) return 0
      return stageStr(0, n.innerHTML ?? '')
    },

    __lin_web_dom_set_inner_html(nodeId, ptr, len) {
      const n = getNode(nodeId)
      if (!n || n.nodeType !== 1) return
      n.innerHTML = readStr(ptr, len)
    },

    __lin_web_dom_scroll_into_view(nodeId) {
      const n = getNode(nodeId)
      if (n && typeof n.scrollIntoView === 'function') n.scrollIntoView()
    },

    __lin_web_dom_scroll_to(nodeId, left, top) {
      getNode(nodeId)?.scrollTo?.({ left, top, behavior: 'instant' })
    },

    __lin_web_dom_rect_fetch(nodeId) {
      const n = getNode(nodeId)
      if (n && typeof n.getBoundingClientRect === 'function') {
        const r = n.getBoundingClientRect()
        stagedRect = [r.x ?? r.left ?? 0, r.y ?? r.top ?? 0, r.width ?? 0, r.height ?? 0]
      } else {
        stagedRect = [0, 0, 0, 0]
      }
    },

    __lin_web_dom_rect_part(idx) {
      return stagedRect[Number(idx)] ?? 0
    },

    __lin_web_dom_observe_resize(nodeId, obsId) {
      const n = getNode(nodeId)
      const oid = Number(obsId)
      const RO = win.ResizeObserver ?? globalThis.ResizeObserver
      if (!n || typeof RO !== 'function') return
      const obs = new RO((entries) => {
        if (!mod || typeof mod.__lin_web_dispatch_resize !== 'function') return
        const entry = entries[entries.length - 1]
        if (!entry) return
        const cr = entry.contentRect
        mod.__lin_web_dispatch_resize(oid, cr.x ?? 0, cr.y ?? 0, cr.width ?? 0, cr.height ?? 0)
      })
      obs.observe(n)
      resizeObservers.set(oid, obs)
    },

    __lin_web_dom_unobserve_resize(obsId) {
      const oid = Number(obsId)
      const obs = resizeObservers.get(oid)
      if (!obs) return
      obs.disconnect()
      resizeObservers.delete(oid)
    },

    __lin_web_dom_observe_intersection(nodeId, obsId) {
      const n = getNode(nodeId)
      const oid = Number(obsId)
      const IO = win.IntersectionObserver ?? globalThis.IntersectionObserver
      if (!n || typeof IO !== 'function') return
      const obs = new IO((entries) => {
        if (!mod || typeof mod.__lin_web_dispatch_intersection !== 'function') return
        const entry = entries[entries.length - 1]
        if (!entry) return
        mod.__lin_web_dispatch_intersection(oid, entry.isIntersecting ? 1 : 0, entry.intersectionRatio ?? 0)
      })
      obs.observe(n)
      intersectionObservers.set(oid, obs)
    },

    __lin_web_dom_unobserve_intersection(obsId) {
      const oid = Number(obsId)
      const obs = intersectionObservers.get(oid)
      if (!obs) return
      obs.disconnect()
      intersectionObservers.delete(oid)
    },

    __lin_web_dom_tag_name(nodeId) {
      const n = getNode(nodeId)
      if (!n || n.nodeType !== 1) return 0
      return stageStr(0, (n.tagName ?? '').toLowerCase())
    },

    __lin_web_dom_node_kind(nodeId) {
      const n = getNode(nodeId)
      if (!n) return stageStr(0, 'invalid')
      if (n.nodeType === 1) return stageStr(0, 'element')
      if (n.nodeType === 3) return stageStr(0, 'text')
      if (n.nodeType === 8) return stageStr(0, 'comment')
      if (n.nodeType === 11) return stageStr(0, 'fragment')
      return stageStr(0, 'invalid')
    },

    __lin_web_dom_dispatch(nodeId, tPtr, tLen, kPtr, kLen) {
      const n = getNode(nodeId)
      if (!n || typeof n.dispatchEvent !== 'function') return
      const eventType = readStr(tPtr, tLen)
      const key = readStr(kPtr, kLen)
      if ((eventType === 'keydown' || eventType === 'keyup') && typeof KeyboardEvent === 'function') {
        n.dispatchEvent(new KeyboardEvent(eventType, { key, bubbles: true, cancelable: true }))
      } else if (typeof Event === 'function') {
        n.dispatchEvent(new Event(eventType, { bubbles: true, cancelable: true }))
      }
    },

    __lin_web_dom_reset() {
      for (const entry of listeners.values()) {
        entry.node.removeEventListener(entry.eventType, entry.fn)
      }
      listeners.clear()
    },

    // --- Window ---
    __lin_web_win_set_timeout(timerId, delayMs) {
      const tid = Number(timerId)
      const handle = setTimeout(() => {
        timers.delete(tid)
        if (mod && typeof mod.__lin_web_dispatch_timer === 'function') {
          mod.__lin_web_dispatch_timer(tid)
        }
      }, Number(delayMs))
      timers.set(tid, handle)
    },

    __lin_web_win_clear_timeout(timerId) {
      const tid = Number(timerId)
      const handle = timers.get(tid)
      if (handle !== undefined) {
        clearTimeout(handle)
        timers.delete(tid)
      }
    },

    __lin_web_win_raf(rafId) {
      const rid = Number(rafId)
      const req = win.requestAnimationFrame ?? ((cb) => setTimeout(() => cb(performance.now()), 16))
      const handle = req.call(win, (ts) => {
        rafs.delete(rid)
        if (mod && typeof mod.__lin_web_dispatch_raf === 'function') {
          mod.__lin_web_dispatch_raf(rid, ts)
        }
      })
      rafs.set(rid, handle)
    },

    __lin_web_win_cancel_raf(rafId) {
      const rid = Number(rafId)
      const handle = rafs.get(rid)
      if (handle !== undefined) {
        const cancel = win.cancelAnimationFrame ?? clearTimeout
        cancel.call(win, handle)
        rafs.delete(rid)
      }
    },

    __lin_web_win_scroll_by(dx, dy) {
      win.scrollBy?.({ left: dx, top: dy, behavior: 'instant' })
    },

    __lin_web_win_get_href() {
      return stageStr(0, win.location ? win.location.href : '')
    },

    __lin_web_win_get_pathname() {
      return stageStr(0, win.location ? win.location.pathname : '/')
    },

    __lin_web_win_set_pathname(ptr, len) {
      const path = readStr(ptr, len)
      if (win.history && typeof win.history.pushState === 'function') {
        win.history.pushState(null, '', path)
      }
    },

    __lin_web_win_replace_state(ptr, len) {
      const path = readStr(ptr, len)
      if (win.history && typeof win.history.replaceState === 'function') {
        win.history.replaceState(null, '', path)
      }
    },

    __lin_web_win_history_back() {
      if (win.history && typeof win.history.back === 'function') win.history.back()
    },

    __lin_web_win_history_forward() {
      if (win.history && typeof win.history.forward === 'function') win.history.forward()
    },

    __lin_web_win_on_popstate(listenerId) {
      const lid = Number(listenerId)
      const fn = () => {
        if (!mod || typeof mod.__lin_web_dispatch_popstate !== 'function') return
        const path = win.location ? win.location.pathname : '/'
        const pLen = stageStr(0, path)
        mod.__lin_web_dispatch_popstate(lid, pLen)
      }
      popStateListeners.set(lid, fn)
      if (typeof win.addEventListener === 'function') {
        win.addEventListener('popstate', fn)
      }
    },

    __lin_web_win_off_popstate(listenerId) {
      const lid = Number(listenerId)
      const fn = popStateListeners.get(lid)
      if (!fn) return
      if (typeof win.removeEventListener === 'function') {
        win.removeEventListener('popstate', fn)
      }
      popStateListeners.delete(lid)
    },

    __lin_web_win_get_hash() {
      return stageStr(0, win.location ? win.location.hash : '')
    },

    __lin_web_win_set_hash(ptr, len) {
      if (!win.location) return
      const raw = readStr(ptr, len)
      const norm = raw === '' ? '' : (raw.startsWith('#') ? raw : '#' + raw)
      win.location.hash = norm
    },

    __lin_web_win_on_hashchange(listenerId) {
      const lid = Number(listenerId)
      const fn = () => {
        if (!mod || typeof mod.__lin_web_dispatch_hashchange !== 'function') return
        const hash = win.location ? win.location.hash : ''
        const hLen = stageStr(0, hash)
        mod.__lin_web_dispatch_hashchange(lid, hLen)
      }
      hashListeners.set(lid, fn)
      if (typeof win.addEventListener === 'function') {
        win.addEventListener('hashchange', fn)
      }
    },

    __lin_web_win_off_hashchange(listenerId) {
      const lid = Number(listenerId)
      const fn = hashListeners.get(lid)
      if (!fn) return
      if (typeof win.removeEventListener === 'function') {
        win.removeEventListener('hashchange', fn)
      }
      hashListeners.delete(lid)
    },

    __lin_web_win_storage_get(kPtr, kLen) {
      if (!win.localStorage) return -1
      const v = win.localStorage.getItem(readStr(kPtr, kLen))
      if (v === null) return -1
      return stageStr(0, v)
    },

    __lin_web_win_storage_set(kPtr, kLen, vPtr, vLen) {
      if (win.localStorage) win.localStorage.setItem(readStr(kPtr, kLen), readStr(vPtr, vLen))
    },

    __lin_web_win_storage_remove(kPtr, kLen) {
      if (win.localStorage) win.localStorage.removeItem(readStr(kPtr, kLen))
    },

    __lin_web_win_storage_clear() {
      if (win.localStorage) win.localStorage.clear()
    },

    __lin_web_win_storage_len() {
      return win.localStorage ? win.localStorage.length : 0
    },

    __lin_web_win_session_get(kPtr, kLen) {
      if (!win.sessionStorage) return -1
      const v = win.sessionStorage.getItem(readStr(kPtr, kLen))
      if (v === null) return -1
      return stageStr(0, v)
    },

    __lin_web_win_session_set(kPtr, kLen, vPtr, vLen) {
      if (win.sessionStorage) win.sessionStorage.setItem(readStr(kPtr, kLen), readStr(vPtr, vLen))
    },

    __lin_web_win_session_remove(kPtr, kLen) {
      if (win.sessionStorage) win.sessionStorage.removeItem(readStr(kPtr, kLen))
    },

    __lin_web_win_session_clear() {
      if (win.sessionStorage) win.sessionStorage.clear()
    },

    __lin_web_win_session_len() {
      return win.sessionStorage ? win.sessionStorage.length : 0
    },

    __lin_web_win_clipboard_write(ptr, len) {
      const text = readStr(ptr, len)
      cachedClipboard = text
      if (win.navigator?.clipboard && typeof win.navigator.clipboard.writeText === 'function') {
        win.navigator.clipboard.writeText(text).catch(() => {})
      }
    },

    __lin_web_win_clipboard_read() {
      return stageStr(0, cachedClipboard)
    },

    __lin_web_win_set_title(ptr, len) {
      if (doc) doc.title = readStr(ptr, len)
    },

    __lin_web_win_get_title() {
      return stageStr(0, doc ? (doc.title ?? '') : '')
    },

    __lin_web_win_inner_width() {
      return typeof win.innerWidth === 'number' ? win.innerWidth : 0
    },

    __lin_web_win_inner_height() {
      return typeof win.innerHeight === 'number' ? win.innerHeight : 0
    },

    __lin_web_win_match_media(ptr, len) {
      if (typeof win.matchMedia !== 'function') return 0
      return win.matchMedia(readStr(ptr, len)).matches ? 1 : 0
    },

    __lin_web_win_on_media_change(listenerId, ptr, len) {
      const lid = Number(listenerId)
      if (typeof win.matchMedia !== 'function') return
      const mql = win.matchMedia(readStr(ptr, len))
      const fn = (e) => {
        if (mod && typeof mod.__lin_web_dispatch_media === 'function') {
          mod.__lin_web_dispatch_media(lid, e.matches ? 1 : 0)
        }
      }
      mediaListeners.set(lid, { mql, fn })
      if (typeof mql.addEventListener === 'function') mql.addEventListener('change', fn)
      else if (typeof mql.addListener === 'function') mql.addListener(fn)
    },

    __lin_web_win_off_media_change(listenerId) {
      const lid = Number(listenerId)
      const entry = mediaListeners.get(lid)
      if (!entry) return
      if (typeof entry.mql.removeEventListener === 'function') entry.mql.removeEventListener('change', entry.fn)
      else if (typeof entry.mql.removeListener === 'function') entry.mql.removeListener(entry.fn)
      mediaListeners.delete(lid)
    },

    __lin_web_win_download_text(fPtr, fLen, cPtr, cLen, mPtr, mLen) {
      if (!doc || typeof Blob !== 'function' || typeof URL?.createObjectURL !== 'function') return
      const filename = readStr(fPtr, fLen)
      const content = readStr(cPtr, cLen)
      const mimeType = readStr(mPtr, mLen) || 'text/plain;charset=utf-8'
      const blob = new Blob([content], { type: mimeType })
      const url = URL.createObjectURL(blob)
      const a = doc.createElement('a')
      a.href = url
      a.download = filename
      a.style.display = 'none'
      const body = getBody()
      if (body) body.appendChild(a)
      a.click()
      if (body && a.parentNode === body) body.removeChild(a)
      setTimeout(() => URL.revokeObjectURL(url), 1000)
    },

    __lin_web_win_console_log(ptr, len) {
      console.log(readStr(ptr, len))
    },

    // --- Canvas 2D ---
    __lin_web_canvas_get_2d(nodeId) {
      const el = getNode(nodeId)
      if (!el || typeof el.getContext !== 'function') return 0
      const ctx = el.getContext('2d')
      if (!ctx) return 0
      const id = nextCanvasId++
      canvasCtxs.set(id, ctx)
      return id
    },
    __lin_web_canvas_release(ctxId) { canvasCtxs.delete(Number(ctxId)) },
    __lin_web_canvas_save(ctxId) { canvasCtxs.get(Number(ctxId))?.save() },
    __lin_web_canvas_restore(ctxId) { canvasCtxs.get(Number(ctxId))?.restore() },
    __lin_web_canvas_fill_style(ctxId, ptr, len) {
      const c = canvasCtxs.get(Number(ctxId))
      if (c) c.fillStyle = readStr(ptr, len)
    },
    __lin_web_canvas_stroke_style(ctxId, ptr, len) {
      const c = canvasCtxs.get(Number(ctxId))
      if (c) c.strokeStyle = readStr(ptr, len)
    },
    __lin_web_canvas_line_width(ctxId, w) {
      const c = canvasCtxs.get(Number(ctxId))
      if (c) c.lineWidth = w
    },
    __lin_web_canvas_font(ctxId, ptr, len) {
      const c = canvasCtxs.get(Number(ctxId))
      if (c) c.font = readStr(ptr, len)
    },
    __lin_web_canvas_global_alpha(ctxId, a) {
      const c = canvasCtxs.get(Number(ctxId))
      if (c) c.globalAlpha = a
    },
    __lin_web_canvas_clear_rect(ctxId, x, y, w, h) { canvasCtxs.get(Number(ctxId))?.clearRect(x, y, w, h) },
    __lin_web_canvas_fill_rect(ctxId, x, y, w, h) { canvasCtxs.get(Number(ctxId))?.fillRect(x, y, w, h) },
    __lin_web_canvas_stroke_rect(ctxId, x, y, w, h) { canvasCtxs.get(Number(ctxId))?.strokeRect(x, y, w, h) },
    __lin_web_canvas_begin_path(ctxId) { canvasCtxs.get(Number(ctxId))?.beginPath() },
    __lin_web_canvas_close_path(ctxId) { canvasCtxs.get(Number(ctxId))?.closePath() },
    __lin_web_canvas_move_to(ctxId, x, y) { canvasCtxs.get(Number(ctxId))?.moveTo(x, y) },
    __lin_web_canvas_line_to(ctxId, x, y) { canvasCtxs.get(Number(ctxId))?.lineTo(x, y) },
    __lin_web_canvas_arc(ctxId, x, y, r, s, e) { canvasCtxs.get(Number(ctxId))?.arc(x, y, r, s, e) },
    __lin_web_canvas_fill(ctxId) { canvasCtxs.get(Number(ctxId))?.fill() },
    __lin_web_canvas_stroke(ctxId) { canvasCtxs.get(Number(ctxId))?.stroke() },
    __lin_web_canvas_fill_text(ctxId, ptr, len, x, y) {
      canvasCtxs.get(Number(ctxId))?.fillText(readStr(ptr, len), x, y)
    },
    __lin_web_canvas_translate(ctxId, x, y) { canvasCtxs.get(Number(ctxId))?.translate(x, y) },
    __lin_web_canvas_scale(ctxId, x, y) { canvasCtxs.get(Number(ctxId))?.scale(x, y) },
    __lin_web_canvas_rotate(ctxId, a) { canvasCtxs.get(Number(ctxId))?.rotate(a) },

    // --- Fetch ---
    __lin_web_fetch_request(id, mPtr, mLen, uPtr, uLen, bPtr, bLen) {
      const fid = Number(id)
      const method = readStr(mPtr, mLen)
      const url = readStr(uPtr, uLen)
      const body = readStr(bPtr, bLen)
      const ctrl = typeof AbortController === 'function' ? new AbortController() : null
      if (ctrl) fetches.set(fid, ctrl)
      const init = { method }
      if (ctrl) init.signal = ctrl.signal
      if (body && method !== 'GET' && method !== 'HEAD') init.body = body
      fetch(url, init)
        .then(async (res) => {
          const text = await res.text()
          fetches.delete(fid)
          if (mod && typeof mod.__lin_web_dispatch_fetch === 'function') {
            const bodyLen = stageStr(0, text)
            const errLen = stageStr(1, '')
            mod.__lin_web_dispatch_fetch(fid, res.status, res.ok ? 1 : 0, bodyLen, errLen)
          }
        })
        .catch((err) => {
          fetches.delete(fid)
          if (mod && typeof mod.__lin_web_dispatch_fetch === 'function') {
            const bodyLen = stageStr(0, '')
            const errLen = stageStr(1, String(err?.message ?? err))
            mod.__lin_web_dispatch_fetch(fid, 0, 0, bodyLen, errLen)
          }
        })
    },

    __lin_web_fetch_abort(id) {
      const fid = Number(id)
      const ctrl = fetches.get(fid)
      if (ctrl) {
        ctrl.abort()
        fetches.delete(fid)
      }
    },

    __lin_web_fetch_request_ex(id, mPtr, mLen, uPtr, uLen, hPtr, hLen, bPtr, bLen, timeoutMs) {
      const fid = Number(id)
      const method = readStr(mPtr, mLen)
      const url = readStr(uPtr, uLen)
      const hdrRaw = readStr(hPtr, hLen)
      const body = readStr(bPtr, bLen)
      const ms = Number(timeoutMs)
      const headers = {}
      if (hdrRaw) {
        const lines = hdrRaw.split('\n')
        for (let i = 0; i + 1 < lines.length; i += 2) {
          if (lines[i]) headers[lines[i]] = lines[i + 1]
        }
      }
      const ctrl = typeof AbortController === 'function' ? new AbortController() : null
      if (ctrl) fetches.set(fid, ctrl)
      let timeoutHandle = null
      if (ctrl && ms > 0) {
        timeoutHandle = setTimeout(() => ctrl.abort(), ms)
      }
      const init = { method, headers }
      if (ctrl) init.signal = ctrl.signal
      if (body && method !== 'GET' && method !== 'HEAD') init.body = body
      fetch(url, init)
        .then(async (res) => {
          if (timeoutHandle !== null) clearTimeout(timeoutHandle)
          const text = await res.text()
          fetches.delete(fid)
          if (mod && typeof mod.__lin_web_dispatch_fetch === 'function') {
            const bodyLen = stageStr(0, text)
            const errLen = stageStr(1, '')
            mod.__lin_web_dispatch_fetch(fid, res.status, res.ok ? 1 : 0, bodyLen, errLen)
          }
        })
        .catch((err) => {
          if (timeoutHandle !== null) clearTimeout(timeoutHandle)
          fetches.delete(fid)
          if (mod && typeof mod.__lin_web_dispatch_fetch === 'function') {
            const bodyLen = stageStr(0, '')
            const errLen = stageStr(1, String(err?.message ?? err))
            mod.__lin_web_dispatch_fetch(fid, 0, 0, bodyLen, errLen)
          }
        })
    },

    // --- Web Audio ---
    __lin_web_audio_create_ctx() {
      const Ctor = win.AudioContext ?? win.webkitAudioContext
      if (!Ctor) return 0
      const ctx = new Ctor()
      const id = nextAudioCtxId++
      audioCtxs.set(id, ctx)
      return id
    },
    __lin_web_audio_close_ctx(ctxId) {
      const id = Number(ctxId)
      const ctx = audioCtxs.get(id)
      if (ctx) {
        ctx.close?.()
        audioCtxs.delete(id)
      }
    },
    __lin_web_audio_resume(ctxId) { audioCtxs.get(Number(ctxId))?.resume?.() },
    __lin_web_audio_current_time(ctxId) { return audioCtxs.get(Number(ctxId))?.currentTime ?? 0 },
    __lin_web_audio_destination(ctxId) {
      const ctx = audioCtxs.get(Number(ctxId))
      if (!ctx) return 0
      const nid = nextAudioNodeId++
      audioNodes.set(nid, ctx.destination)
      return nid
    },
    __lin_web_audio_create_osc(ctxId, ptr, len, freq) {
      const ctx = audioCtxs.get(Number(ctxId))
      if (!ctx) return 0
      const osc = ctx.createOscillator()
      osc.type = readStr(ptr, len) || 'sine'
      osc.frequency.value = freq
      const nid = nextAudioNodeId++
      audioNodes.set(nid, osc)
      return nid
    },
    __lin_web_audio_create_gain(ctxId, gain) {
      const ctx = audioCtxs.get(Number(ctxId))
      if (!ctx) return 0
      const g = ctx.createGain()
      g.gain.value = gain
      const nid = nextAudioNodeId++
      audioNodes.set(nid, g)
      return nid
    },
    __lin_web_audio_set_gain(nodeId, gain) {
      const n = audioNodes.get(Number(nodeId))
      if (n && n.gain) n.gain.value = gain
    },
    __lin_web_audio_set_freq(nodeId, freq) {
      const n = audioNodes.get(Number(nodeId))
      if (n && n.frequency) n.frequency.value = freq
    },
    __lin_web_audio_connect(srcId, dstId) {
      const s = audioNodes.get(Number(srcId))
      const d = audioNodes.get(Number(dstId))
      if (s && d) s.connect(d)
    },
    __lin_web_audio_start_osc(nodeId, whenSec) {
      const n = audioNodes.get(Number(nodeId))
      if (n && typeof n.start === 'function') n.start(whenSec)
    },
    __lin_web_audio_stop_osc(nodeId, whenSec) {
      const n = audioNodes.get(Number(nodeId))
      if (n && typeof n.stop === 'function') n.stop(whenSec)
    },
    __lin_web_audio_active_ctxs() {
      return audioCtxs.size
    },

    // --- WebSocket ---
    __lin_web_ws_connect(wsId, uPtr, uLen) {
      const id = Number(wsId)
      const url = readStr(uPtr, uLen)
      const WS = win.WebSocket ?? globalThis.WebSocket
      if (typeof WS !== 'function') return
      const ws = new WS(url)
      sockets.set(id, ws)
      ws.addEventListener('open', () => {
        if (mod && typeof mod.__lin_web_dispatch_ws_open === 'function') {
          mod.__lin_web_dispatch_ws_open(id)
        }
      })
      ws.addEventListener('message', (e) => {
        if (mod && typeof mod.__lin_web_dispatch_ws_message === 'function') {
          const data = typeof e.data === 'string' ? e.data : String(e.data ?? '')
          const mLen = stageStr(0, data)
          mod.__lin_web_dispatch_ws_message(id, mLen)
        }
      })
      ws.addEventListener('close', (e) => {
        sockets.delete(id)
        if (mod && typeof mod.__lin_web_dispatch_ws_close === 'function') {
          const rLen = stageStr(0, e.reason ?? '')
          mod.__lin_web_dispatch_ws_close(id, e.code ?? 1000, rLen)
        }
      })
      ws.addEventListener('error', () => {
        if (mod && typeof mod.__lin_web_dispatch_ws_error === 'function') {
          const eLen = stageStr(0, 'WebSocket error')
          mod.__lin_web_dispatch_ws_error(id, eLen)
        }
      })
    },

    __lin_web_ws_send(wsId, mPtr, mLen) {
      const ws = sockets.get(Number(wsId))
      if (ws && ws.readyState === 1) ws.send(readStr(mPtr, mLen))
    },

    __lin_web_ws_close(wsId) {
      const id = Number(wsId)
      const ws = sockets.get(id)
      if (ws) {
        sockets.delete(id)
        ws.close()
      }
    },

    __lin_web_ws_ready_state(wsId) {
      const ws = sockets.get(Number(wsId))
      return ws ? ws.readyState : 3
    },

    // --- JS Interop ---
    __lin_web_interop_call(nPtr, nLen, pPtr, pLen) {
      const name = readStr(nPtr, nLen)
      const payload = readStr(pPtr, pLen)
      const fn = hostFuncs.get(name) ?? globalHostFuncs.get(name)
      if (typeof fn !== 'function') return 0
      const res = fn(payload)
      return stageStr(0, res == null ? '' : String(res))
    }
  }

  return {
    imports,

    /** Installs all host functions on `globalThis` (required for Lin `js-none`). */
    installGlobals() {
      for (const [k, v] of Object.entries(imports)) {
        globalThis[k] = v
      }
      return this
    },

    /** Attaches a Lin ES module namespace or `WebAssembly.Instance.exports`. */
    attach(exportsObj) {
      mod = exportsObj
      return this
    },

    /** Registers a bridge-scoped JS interop handler callable via `web.interop.CallJs(name, payload)`. */
    registerHostFunc(name, fn) {
      hostFuncs.set(String(name), fn)
      return this
    },

    /** Unregisters a bridge-scoped JS interop handler. */
    unregisterHostFunc(name) {
      hostFuncs.delete(String(name))
      return this
    },

    /** Removes all active DOM/hash/popstate/resize listeners, timers, RAFs, fetches, sockets, and closes audio contexts. */
    dispose() {
      for (const entry of listeners.values()) {
        entry.node.removeEventListener(entry.eventType, entry.fn)
      }
      listeners.clear()
      for (const obs of resizeObservers.values()) obs.disconnect()
      resizeObservers.clear()
      for (const obs of intersectionObservers.values()) obs.disconnect()
      intersectionObservers.clear()
      for (const h of timers.values()) clearTimeout(h)
      timers.clear()
      const cancelRaf = win.cancelAnimationFrame ?? clearTimeout
      for (const h of rafs.values()) cancelRaf(h)
      rafs.clear()
      for (const fn of hashListeners.values()) {
        if (typeof win.removeEventListener === 'function') {
          win.removeEventListener('hashchange', fn)
        }
      }
      hashListeners.clear()
      for (const fn of popStateListeners.values()) {
        if (typeof win.removeEventListener === 'function') {
          win.removeEventListener('popstate', fn)
        }
      }
      popStateListeners.clear()
      for (const entry of mediaListeners.values()) {
        if (typeof entry.mql.removeEventListener === 'function') entry.mql.removeEventListener('change', entry.fn)
        else if (typeof entry.mql.removeListener === 'function') entry.mql.removeListener(entry.fn)
      }
      mediaListeners.clear()
      for (const ctrl of fetches.values()) ctrl.abort()
      fetches.clear()
      for (const ws of sockets.values()) ws.close()
      sockets.clear()
      for (const ctx of audioCtxs.values()) ctx.close?.()
      audioCtxs.clear()
      audioNodes.clear()
      canvasCtxs.clear()
    },

    /** Returns live host-side handle counts (useful for browser E2E leak assertions). */
    stats() {
      return {
        nodes: nodes.size,
        listeners: listeners.size,
        resizeObservers: resizeObservers.size,
        intersectionObservers: intersectionObservers.size,
        timers: timers.size,
        rafs: rafs.size,
        hashListeners: hashListeners.size,
        popStateListeners: popStateListeners.size,
        mediaListeners: mediaListeners.size,
        canvasCtxs: canvasCtxs.size,
        fetches: fetches.size,
        sockets: sockets.size,
        audioCtxs: audioCtxs.size
      }
    }
  }
}

function resolveModuleHref(url) {
  if (url instanceof URL) return url.href
  const s = String(url)
  if (/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(s)) return s
  if (typeof globalThis.location?.href === 'string') {
    return new URL(s, globalThis.location.href).href
  }
  return s
}

/**
 * Loads a Lin `--target js-none` (`.mjs`) module, attaches the host bridge, and invokes `entry` if exported.
 * Relative string URLs are resolved against `window.location.href` in browsers (or pass `new URL(..., import.meta.url)`).
 * @param {string | URL} url
 * @param {{ entry?: string, root?: Element | null, window?: Window, document?: Document }} [options]
 */
export async function loadLinJs(url, options = {}) {
  const bridge = createWebBridge(options).installGlobals()
  const href = resolveModuleHref(url)
  const mod = await import(href)
  bridge.attach(mod)
  const entry = options.entry ?? 'Mount'
  if (entry && typeof mod[entry] === 'function') {
    mod[entry]()
  }
  return { mod, bridge }
}

/**
 * Loads a Lin `--target wasm32-none` (`.wasm`) module, attaches the host bridge, and invokes `entry` if exported.
 * @param {string | URL | ArrayBuffer | Uint8Array} source
 * @param {{ entry?: string, root?: Element | null, window?: Window, document?: Document }} [options]
 */
export async function loadLinWasm(source, options = {}) {
  const bridge = createWebBridge(options)
  let bytes
  if (source instanceof ArrayBuffer || ArrayBuffer.isView(source)) {
    bytes = source
  } else {
    const res = await fetch(source)
    if (!res.ok) throw new Error(`[lin-web] failed to fetch wasm: ${res.status}`)
    bytes = await res.arrayBuffer()
  }
  const { instance } = await WebAssembly.instantiate(bytes, { env: bridge.imports })
  bridge.attach(instance.exports)
  const entry = options.entry ?? 'Mount'
  if (entry && typeof instance.exports[entry] === 'function') {
    instance.exports[entry]()
  }
  return { mod: instance.exports, instance, bridge }
}

/**
 * Auto-loads either a `.wasm` (`wasm32-none`) or `.mjs` (`js-none`) Lin artifact.
 * @param {string | URL} url
 * @param {{ entry?: string, root?: Element | null, window?: Window, document?: Document }} [options]
 */
export async function loadLinWeb(url, options = {}) {
  const href = url instanceof URL ? url.href : String(url)
  if (href.endsWith('.wasm')) return loadLinWasm(url, options)
  return loadLinJs(url, options)
}
