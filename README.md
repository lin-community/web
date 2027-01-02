# web (`lin-community/web`)

English | [简体中文](README.zh-CN.md)

Zero-dependency browser Web API bindings and native headless DOM/SSR runtime for [Lin](https://linlang.dev). Requires **Lin `>=0.22.0`** (version `0.2.6`, migrated to `core.alloc`).

## Architecture

`web` separates all browser APIs behind opaque integer Handle tables (`NodeId`, `EventId`, `TimerId`, `RafId`, `CanvasCtxId`, `FetchId`, `AudioCtxId`, `AudioNodeId`) and switches implementations at compile time via `@file:When(...)`:

- **Browser Backend (`js-none` & `wasm32-none`)**:
  - Uses `@Extern` host calls and `@Export` dispatch hooks over linear memory (`fixed (s) { s.AsPtr() }` + `TextDecoder`/`TextEncoder` staging).
  - Paired with the zero-dependency native ESM host bridge [`bridge/lin-web.mjs`](bridge/lin-web.mjs), which works identically for both `.mjs` (`js-none`) and `.wasm` (`wasm32-none`) builds.
- **Native Headless / SSR Backend (default `lin test` / native targets)**:
  - Pure Lin in-memory DOM tree supporting `ToHtml()` / `InnerHtml()` HTML serialization, `QuerySelector` / `QuerySelectorAll`, controlled form properties (`value`, `checked`, `disabled`), event bubbling, programmatic event dispatch (`DispatchClick`, `DispatchInput`, `DispatchChange`, `DispatchCheck`, `DispatchKeyDown`, `DispatchSubmit`, `DispatchHashChange`), and active listener/timer leak counters.

## Modules

| Module | Highlights |
|---|---|
| `web` | `VERSION`, `IsBrowserTarget()`, `Reset()` |
| `web.dom` | `NodeId`, `EventId`, `Event` (mouse coords & modifier keys), `Rect`, `DocumentBody`, `DocumentHead`, `GetElementById`, `CreateElement`/`CreateText`/`CreateComment`/`CreateFragment`, `AppendChild`/`InsertBefore`/`RemoveChild`/`RemoveNode`/`ClearChildren`, `SetText`/`GetText`, `SetAttr`/`RemoveAttr`/`HasAttr`, `AddClass`/`RemoveClass`/`ToggleClass`/`HasClass`, `SetStyle`/`GetStyle`/`RemoveStyle`, `SetValue`/`GetValue`/`SetChecked`/`GetChecked`/`SetDisabled`/`GetDisabled`, `Listen`/`ListenWithOptions`/`Unlisten`/`ActiveListenerCount`/`NodeListenerCount`, `ToHtml`/`InnerHtml`/`SetInnerHtml`, `ScrollIntoView`/`GetBoundingRect`/`ObserveResize`/`UnobserveResize`/`ObserveIntersection`/`UnobserveIntersection`, `QuerySelector`/`QuerySelectorAll`, `Dispatch*` |
| `web.window` | `SetTimeout`/`ClearTimeout`/`FlushTimers`, `RequestAnimationFrame`/`CancelAnimationFrame`/`FlushAnimationFrames`, `GetLocationHref`/`GetPathname`/`SetPathname`/`PushState`/`ReplaceState`/`HistoryBack`/`HistoryForward`/`OnPopState`/`OffPopState`/`ActivePopStateListenerCount`/`DispatchPopState`, `GetHash`/`SetHash`/`OnHashChange`/`OffHashChange`/`DispatchHashChange`, `SetTitle`/`GetTitle`, `InnerWidth`/`InnerHeight`/`SetViewportSize`, `MatchMedia`/`OnMediaChange`/`OffMediaChange`/`ActiveMediaListenerCount`/`DispatchMediaChange`, `DownloadText`/`DownloadedFiles`, `Storage*`, `SessionStorage*`, `ClipboardWriteText`/`ClipboardReadText`, `ConsoleLog` |
| `web.url` | `UrlParts`, `EncodeComponent`, `DecodeComponent`, `ParseQuery`, `BuildQuery`, `SplitPathAndQuery` |
| `web.ws` | `WsId`, `Connect`/`Send`/`Close`/`ReadyState`/`OnOpen`/`OnMessage`/`OnClose`/`OnError`/`ActiveSocketCount`, headless `SimulateOpen`/`SimulateMessage`/`SimulateClose`/`SimulateError`/`SentMessages` |
| `web.interop` | `CallJs(name, payload)` + browser `registerHostFunc(name, fn)` / headless `RegisterMock`/`ClearMocks` |
| `web.canvas` | `CanvasCtxId`, `GetContext2D`, `Save`/`Restore`, `SetFillStyle`/`SetStrokeStyle`/`SetLineWidth`/`SetFont`/`SetGlobalAlpha`, `ClearRect`/`FillRect`/`StrokeRect`, `BeginPath`/`ClosePath`/`MoveTo`/`LineTo`/`Arc`/`Fill`/`Stroke`, `FillText`, `Translate`/`Scale`/`Rotate`, headless `CommandCount`/`Commands` |
| `web.fetch` | `FetchId`, `FetchResponse`, `Request`/`RequestWithHeaders`/`Get`/`Post`/`Put`/`Patch`/`Delete`/`Abort`, headless `MockResponse`/`ClearMocks` |
| `web.audio` | `AudioCtxId`, `AudioNodeId`, `CreateContext`/`CloseContext`/`Resume`/`CurrentTime`/`Destination`, `CreateOscillator`/`CreateGain`/`SetGain`/`SetFrequency`/`Connect`/`StartOscillator`/`StopOscillator` |

## Usage

### Input, focus and DOM lifetime

- `dom.Event` exposes `pointerId`, `pointerType`, `isPrimary`, keyboard modifiers, `repeat` and `isComposing`. Call `dom.PreventDefault()` synchronously inside a listener to cancel just the matching gesture. Nested dispatch restores the outer event. `dom.DefaultPrevented()` reports its current state.
- `dom.SetPointerCapture(node, ev.pointerId)` returns whether capture succeeded. Handle `pointerup`, `pointercancel` and `lostpointercapture`. Use `dom.HasPointerCapture` and `dom.ReleasePointerCapture` for cleanup. Native tests can dispatch a `dom.Event` with pointer fields via `dom.DispatchEvent`.
- `dom.ActiveElement()` pairs with `dom.Focus` and `dom.Blur`. `dom.ScrollTo` scrolls a container and `window.ScrollBy` scrolls the viewport. `dom.AnimateOffset` animates a layout delta in CSS pixels over the specified milliseconds and respects reduced motion. Scrolling and animation are no-ops in headless tests.
- `dom.RemoveNode` detaches a reusable node. After stopping listeners and observers, use `dom.DisposeTree` for permanent teardown. It releases all descendant handles except subtrees marked with `dom.PreserveTree(node, true)`. Clear that flag before final disposal. `dom.ActiveNodeCount()` reports currently retained handles, including text, comment and detached nodes.

### Installation

Requires **Lin `>=0.22.0`**.

```toml
[dependencies]
"lin-community/web" = "^0.2.6"
```

### Native Headless Testing & SSR

```lin
import web.dom

let ul = dom.CreateElement("ul")
let li = dom.CreateElement("li")
dom.SetText(li, "Hello Lin Web")
dom.AppendChild(ul, li)
let html = dom.ToHtml(ul) // "<ul><li>Hello Lin Web</li></ul>"
```

### Browser (`--target js-none` or `--target wasm32-none`)

Export a `Mount` entry point in your Lin app:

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

Build and load in HTML with zero bundler:

```powershell
lin build --target js-none -o dist/app.mjs
# or: lin build --target wasm32-none -o dist/app.wasm
```

```html
<script type="module">
  import { loadLinWeb } from './bridge/lin-web.mjs'
  await loadLinWeb('./dist/app.mjs', { entry: 'Mount' })
</script>
```

For a static page without an inline script, place both bridge modules together and declare the Lin module in markup. The module path is relative to the page.

```html
<script type="module" src="./bridge/lin-mount.mjs" data-lin-module="./dist/app.mjs" data-lin-entry="Mount"></script>
```

## Recent Highlights (`0.2.2`)

- Migrated to **Lin `>=0.22.0`** and `core.alloc`.
- Optimized headless DOM list mutations and chunked HTML escaping in `src/dom/dom_headless.lin`.
- Added headless DOM/SSR benchmarks (`src/dom/web_bench_test.lin`: `BenchDomBuildAndSsr200`, `BenchDomSsrSerialize500`, `BenchDomSsrEscapeHeavy`, `BenchDomReorderChildren200`).

## Development

```powershell
lin fmt --check
lin check --deny-warnings
lin test --no-cache
lin bench . --samples 5 --time 200ms
lin build --target js-none -o .lin/web.mjs
lin build --target wasm32-none -o .lin/web.wasm
```

## License

Apache-2.0 — see [LICENSE](LICENSE).
