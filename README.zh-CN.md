# web (`lin-community/web`)

[English](README.md) | 简体中文

面向 [Lin](https://linlang.dev) 的零依赖浏览器 Web API 绑定与原生无头 DOM/SSR 运行时。最低要求 **Lin `>=0.22.0`**（当前版本 `0.2.6`，已迁移至 `core.alloc`）。

## 架构

`web` 将所有浏览器 API 封装在不透明整数句柄表（`NodeId`、`EventId`、`TimerId`、`RafId`、`CanvasCtxId`、`FetchId`、`AudioCtxId`、`AudioNodeId`）之后，并通过 `@file:When(...)` 在编译期切换后端实现：

- **浏览器后端（`js-none` 与 `wasm32-none`）**：
  - 通过 `@Extern` 宿主调用与 `@Export` 分发钩子跨越线性内存通信（`fixed (s) { s.AsPtr() }` + `TextDecoder`/`TextEncoder` 暂存）。
  - 配套零依赖原生 ESM 宿主桥 [`bridge/lin-web.mjs`](bridge/lin-web.mjs)，同时支持 `.mjs`（`js-none`）与 `.wasm`（`wasm32-none`）构建产物。
- **原生无头 / SSR 后端（默认 `lin test` / 原生目标）**：
  - 纯 Lin 内存 DOM 树，支持 `ToHtml()` / `InnerHtml()` HTML 序列化、`QuerySelector` / `QuerySelectorAll`、受控表单属性（`value`、`checked`、`disabled`）、事件冒泡、编程式事件派发（`DispatchClick`、`DispatchInput`、`DispatchChange`、`DispatchCheck`、`DispatchKeyDown`、`DispatchSubmit`、`DispatchHashChange`）以及活跃监听器/定时器泄漏计数。

## 模块一览

| 模块 | 主要能力 |
|---|---|
| `web` | `VERSION`、`IsBrowserTarget()`、`Reset()` |
| `web.dom` | `NodeId`、`EventId`、`Event`（鼠标坐标与修饰键）、`Rect`、`DocumentBody`、`DocumentHead`、`GetElementById`、`CreateElement`/`CreateText`/`CreateComment`/`CreateFragment`、`AppendChild`/`InsertBefore`/`RemoveChild`/`RemoveNode`/`ClearChildren`、`SetText`/`GetText`、`SetAttr`/`RemoveAttr`/`HasAttr`、`AddClass`/`RemoveClass`/`ToggleClass`/`HasClass`、`SetStyle`/`GetStyle`/`RemoveStyle`、`SetValue`/`GetValue`/`SetChecked`/`GetChecked`/`SetDisabled`/`GetDisabled`、`Listen`/`ListenWithOptions`/`Unlisten`/`ActiveListenerCount`/`NodeListenerCount`、`ToHtml`/`InnerHtml`/`SetInnerHtml`、`ScrollIntoView`/`GetBoundingRect`/`ObserveResize`/`UnobserveResize`/`ObserveIntersection`/`UnobserveIntersection`、`QuerySelector`/`QuerySelectorAll`、`Dispatch*` |
| `web.window` | `SetTimeout`/`ClearTimeout`/`FlushTimers`、`RequestAnimationFrame`/`CancelAnimationFrame`/`FlushAnimationFrames`、`GetLocationHref`/`GetPathname`/`SetPathname`/`PushState`/`ReplaceState`/`HistoryBack`/`HistoryForward`/`OnPopState`/`OffPopState`/`ActivePopStateListenerCount`/`DispatchPopState`、`GetHash`/`SetHash`/`OnHashChange`/`OffHashChange`/`DispatchHashChange`、`SetTitle`/`GetTitle`、`InnerWidth`/`InnerHeight`/`SetViewportSize`、`MatchMedia`/`OnMediaChange`/`OffMediaChange`/`ActiveMediaListenerCount`/`DispatchMediaChange`、`DownloadText`/`DownloadedFiles`、`Storage*`、`SessionStorage*`、`ClipboardWriteText`/`ClipboardReadText`、`ConsoleLog` |
| `web.url` | `UrlParts`、`EncodeComponent`、`DecodeComponent`、`ParseQuery`、`BuildQuery`、`SplitPathAndQuery` |
| `web.ws` | `WsId`、`Connect`/`Send`/`Close`/`ReadyState`/`OnOpen`/`OnMessage`/`OnClose`/`OnError`/`ActiveSocketCount`，无头测试 `SimulateOpen`/`SimulateMessage`/`SimulateClose`/`SimulateError`/`SentMessages` |
| `web.interop` | `CallJs(name, payload)`，以及浏览器端 `registerHostFunc(name, fn)` / 无头端 `RegisterMock`/`ClearMocks` |
| `web.canvas` | `CanvasCtxId`、`GetContext2D`、`Save`/`Restore`、`SetFillStyle`/`SetStrokeStyle`/`SetLineWidth`/`SetFont`/`SetGlobalAlpha`、`ClearRect`/`FillRect`/`StrokeRect`、`BeginPath`/`ClosePath`/`MoveTo`/`LineTo`/`Arc`/`Fill`/`Stroke`、`FillText`、`Translate`/`Scale`/`Rotate`，无头测试 `CommandCount`/`Commands` |
| `web.fetch` | `FetchId`、`FetchResponse`、`Request`/`RequestWithHeaders`/`Get`/`Post`/`Put`/`Patch`/`Delete`/`Abort`，无头端 `MockResponse`/`ClearMocks` |
| `web.audio` | `AudioCtxId`、`AudioNodeId`、`CreateContext`/`CloseContext`/`Resume`/`CurrentTime`/`Destination`、`CreateOscillator`/`CreateGain`/`SetGain`/`SetFrequency`/`Connect`/`StartOscillator`/`StopOscillator` |

## 使用说明

### 输入、焦点与 DOM 生命周期

- `dom.Event` 暴露 `pointerId`、`pointerType`、`isPrimary`、键盘修饰键、`repeat` 与 `isComposing`。在监听器内同步调用 `dom.PreventDefault()` 可取消对应手势；嵌套派发会恢复外层事件；`dom.DefaultPrevented()` 返回当前状态。
- `dom.SetPointerCapture(node, ev.pointerId)` 返回指针捕获是否成功，需配合处理 `pointerup`、`pointercancel` 与 `lostpointercapture`，并使用 `dom.HasPointerCapture` 和 `dom.ReleasePointerCapture` 清理。原生测试可通过 `dom.DispatchEvent` 派发包含指针字段的 `dom.Event`。
- `dom.ActiveElement()` 与 `dom.Focus`、`dom.Blur` 配套使用。`dom.ScrollTo` 滚动容器，`window.ScrollBy` 滚动视口。`dom.AnimateOffset` 在指定毫秒内按 CSS 像素动画偏移并尊重 `prefers-reduced-motion`；滚动与动画在无头测试中为空操作。
- `dom.RemoveNode` 仅卸载可复用节点。停止监听器与观察器后，使用 `dom.DisposeTree` 永久释放子树句柄（标记了 `dom.PreserveTree(node, true)` 的子树除外，最终释放前需清除该标记）。`dom.ActiveNodeCount()` 返回当前保留的句柄数（含文本、注释与游离节点）。

### 安装

要求 **Lin `>=0.22.0`**。

```toml
[dependencies]
"lin-community/web" = "^0.2.6"
```

### 原生无头测试与 SSR

```lin
import web.dom

let ul = dom.CreateElement("ul")
let li = dom.CreateElement("li")
dom.SetText(li, "Hello Lin Web")
dom.AppendChild(ul, li)
let html = dom.ToHtml(ul) // "<ul><li>Hello Lin Web</li></ul>"
```

### 浏览器端（`--target js-none` 或 `--target wasm32-none`）

在 Lin 应用中导出 `Mount` 入口函数：

```lin
import web.dom

@Export("Mount")
pub fun Mount() {
	let body = dom.DocumentBody()
	let h1 = dom.CreateElement("h1")
	dom.SetText(h1, "Hello from Lin!")
	dom.AppendChild(body, h1)
}

pub fun Main() -> I64 {
	0
}
```

无需打包器，直接构建并在 HTML 中加载：

```powershell
lin build --target js-none -o dist/app.mjs
# 或：lin build --target wasm32-none -o dist/app.wasm
```

```html
<script type="module">
  import { loadLinWeb } from './bridge/lin-web.mjs'
  await loadLinWeb('./dist/app.mjs', { entry: 'Mount' })
</script>
```

对于不含内联脚本的静态页面，可将两个桥接模块放在一起并通过 HTML 属性声明入口：

```html
<script type="module" src="./bridge/lin-mount.mjs" data-lin-module="./dist/app.mjs" data-lin-entry="Mount"></script>
```

## 近期更新（`0.2.2`）

- 升级至 **Lin `>=0.22.0`** 并迁移至 `core.alloc`。
- 优化 `src/dom/dom_headless.lin` 中的无头 DOM 列表变更与分块 HTML 转义。
- 新增无头 DOM/SSR 基准测试（`src/dom/web_bench_test.lin`：`BenchDomBuildAndSsr200`、`BenchDomSsrSerialize500`、`BenchDomSsrEscapeHeavy`、`BenchDomReorderChildren200`）。

## 开发与验证

```powershell
lin fmt --check
lin check --deny-warnings
lin test --no-cache
lin bench . --samples 5 --time 200ms
lin build --target js-none -o .lin/web.mjs
lin build --target wasm32-none -o .lin/web.wasm
```

## 许可证

Apache-2.0 — 详见 [LICENSE](LICENSE)。
