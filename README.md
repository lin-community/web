# web (`lin-community/web`)

Zero-dependency browser Web API bindings and native headless DOM/SSR runtime for [Lin](https://linlang.dev) (`0.18.0+`).

## Architecture

`web` separates all browser APIs behind opaque integer Handle tables (`NodeId`, `EventId`, `TimerId`, `RafId`, `CanvasCtxId`, `FetchId`, `AudioCtxId`, `AudioNodeId`) and switches implementations at compile time via `@file:When(...)`:

- **Browser Backend (`js-none` / `--target js-web` & `wasm32-none`)**:
  - Uses `@Extern` host calls and `@Export` dispatch hooks over linear memory (`fixed (s) { s.AsPtr() }` + `TextDecoder`/`TextEncoder` staging).
  - Paired with the zero-dependency native ESM host bridge [`bridge/lin-web.mjs`](bridge/lin-web.mjs), which works identically for both `.mjs` (`js-web`) and `.wasm` (`wasm32-none`) builds.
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

### Installation

```toml
[dependencies]
web = { git = "https://github.com/lin-community/web" }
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

### Browser (`--target js-web` or `--target wasm32-none`)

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
lin build --target js-web -o dist/app.mjs
# or: lin build --target wasm32-none -o dist/app.wasm
```

```html
<script type="module">
  import { loadLinWeb } from './bridge/lin-web.mjs'
  await loadLinWeb('./dist/app.mjs', { entry: 'Mount' })
</script>
```

## Development

```powershell
lin fmt --check
lin check --deny-warnings
lin test --no-cache
lin build --target js-web -o .lin/web.mjs
lin build --target wasm32-none -o .lin/web.wasm
```

## License

Apache-2.0 — see [LICENSE](LICENSE).
