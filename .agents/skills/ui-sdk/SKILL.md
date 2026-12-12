---
name: ui-sdk
description: How to build with UI SDK (@ui-sdk/web, @ui-sdk/react and @ui-sdk/core, version 0.1.0-beta.24), the component library Jarvis draws with. Use it before drawing a visual with ui-* elements, before building a web app for the user with UI SDK, and when changing app/ code that uses @ui-sdk/*. Covers which components exist, how their parts nest, their attributes and events, styling, and how to make what you build readable and operable by an agent.
---

# UI SDK

UI SDK (from vercel-labs/ui) is a library of UI behaviors: keyboard navigation, focus, selection, popups and the ARIA they need. `@ui-sdk/core` holds the behaviors; `@ui-sdk/web` renders them as custom elements (`<ui-switch>`), `@ui-sdk/react` as React components. They render no styles of their own; `@ui-sdk/core/web.css` gives them a default look. Every component can also be read and operated by an agent through UI SDK's agent bridge (`createAgent`), which is why Jarvis builds with it: what it draws, it can read and work.

This skill is written for version **0.1.0-beta.24** of these packages. The library is in beta and changes between versions: where the installed types or docs disagree with this page, they win.

## Where you use it

### 1. A visual (show_visual)

A visual runs in an isolated frame with no imports and no bundler. The web elements listed under "Components in a visual" below are already registered, web.css is applied, and the agent bridge is running. Write plain HTML, CSS and scripts:

```html
<ui-tabs default-value="disk">
  <ui-tabs-list aria-label="Usage">
    <ui-tabs-tab value="disk"><button>Disk</button></ui-tabs-tab>
    <ui-tabs-tab value="limit"><button>Limit</button></ui-tabs-tab>
  </ui-tabs-list>
  <ui-tabs-panel value="disk">
    <ui-meter value="68">
      <ui-meter-label>Disk used</ui-meter-label>
      <ui-meter-value></ui-meter-value>
      <ui-meter-track><ui-meter-indicator></ui-meter-indicator></ui-meter-track>
    </ui-meter>
  </ui-tabs-panel>
  <ui-tabs-panel value="limit">
    <ui-slider default-value="80">
      <ui-slider-value></ui-slider-value>
      <ui-slider-control>
        <ui-slider-track>
          <ui-slider-indicator></ui-slider-indicator>
          <ui-slider-thumb aria-label="Warn at"></ui-slider-thumb>
        </ui-slider-track>
      </ui-slider-control>
    </ui-slider>
  </ui-tabs-panel>
</ui-tabs>
<ui-button id="save"><button>Save</button></ui-button>
<script>
  document.querySelector("#save").addEventListener("action", () => {
    jarvis.say(`Warn at ${document.querySelector("ui-slider").value}%`);
  });
</script>
```

- A part that acts on a press wraps a native element (`<ui-tabs-tab><button>`); the composition under each component shows which.
- Name every control (a label part or `aria-label`): visual_read, visual_query and visual_act find components by that name, and the values the user changes reach you under it.
- Every `button`, `input`, `select` and `textarea` sits inside its UI SDK element. A bare one is invisible to the agent bridge, and show_visual refuses it.
- `data-agent-confirm="<what it does>"` on an element means Jarvis can never change it through visual_act (there is nobody in the frame to ask), so use it only for what the user must do by hand.
- A visual has no `ui-input` or text field. For text entry, ask in your reply instead.

### 2. A web app built for the user

Use `@ui-sdk/web` for plain HTML pages and `@ui-sdk/react` in a React app, each with `@ui-sdk/core` at the same version, installed with the project's package manager.

- Import each component from its own entry: `import "@ui-sdk/web/select"` registers its elements; `import { Select, SelectTrigger } from "@ui-sdk/react/select"` in React. Never from the package root, never `@ui-sdk/core/internal/*`.
- For the default look, import `@ui-sdk/core/web.css` once, and put `@import "@ui-sdk/core/layer.css";` at the top of the global stylesheet. With Tailwind, import web.css in that stylesheet after Tailwind instead, so Tailwind's base doesn't reset it: `@import "@ui-sdk/core/layer.css";`, then `@import "tailwindcss";`, then `@import "@ui-sdk/core/web.css" layer(components);`.
- The installed docs are the full reference for every component: `node_modules/@ui-sdk/web/docs/llms.txt` (or `@ui-sdk/react/docs/llms.txt`) is the index; read only the component pages you need (`docs/components/<name>.md`). `docs/core.md` is long: search it by heading, never read it whole. The `.d.ts` files are the API; don't read compiled `dist/*.js`.
- Make it operable by Jarvis: create the bridge once, before the page renders, from the same package as the components, and expose it as WebMCP tools, so that browser_tools and browser_call_tool can work the app:

  ```ts
  import { createAgent, registerTools } from "@ui-sdk/web/agent"

  const agent = createAgent()
  registerTools(agent, { allow: (step) => !step.confirm })
  ```

  `agent.snapshot()` lists the components with their state and actions, `agent.query({ text, within, kind })` finds components and list items, and `agent.act({ steps })` runs steps like `{ ref: "Project name", action: "setValue", args: ["Atlas"] }`. `allow` refuses the steps on `data-agent-confirm` elements, which need the user.
- Mark what needs a person: `data-agent-confirm="<what it does, for the person asked>"` on delete, pay or send (on the confirming button, not the trigger that opens a dialog), `data-agent-secret` on a field an agent may fill but never read, `data-agent-hidden` on a region an agent must not see.
- A plain `<a href>` or a router link is not a component, so the agent can't find or press it: render a link the agent should follow through a button (the Links section of the Button page).
- Keep app state in the change events (`valuechange`, `checkedchange` and the others; `onValueChange` and the others in React), not in click or key listeners: an agent's change calls the component's API and never fires `click` or `keydown`. `detail.source === "agent"` tells an agent's change apart.

### 3. Jarvis's own app (when working on its repository)

In that repository, `app/` uses `@ui-sdk/react` with web.css. `app/visual-runtime.ts` decides which `@ui-sdk/web` elements a visual has: a component added there must also be added to "Components in a visual" below. The type definitions are in `node_modules/@ui-sdk/web/`, `node_modules/@ui-sdk/react/` and `node_modules/@ui-sdk/core/`.

## Rules for every use

- **One shape.** A root element holds the state, and its parts nest inside it as the component's composition shows. Your own layout elements can sit between them.
- **Attributes in kebab case.** Options are attributes like `default-value`, `default-checked`, `default-open`, `read-only`. Leave a boolean out to turn it off; one that is on by default turns off with `"false"`. Lists are comma-separated (`default-value="bold,italic"`). In React the same options are camelCase props.
- **Start or change.** The `default-*` attribute sets where it starts. The live `value`, `checked`, `open` or `pressed` property reads and sets it; setting it fires no event. Each root's `api` property holds its controller (`toggle()`, `setValue()`, ...), whose changes do fire events.
- **Events.** A change fires a lowercase DOM event on the element that changed (`valuechange`, `checkedchange`, `openchange`, `pressedchange`), which doesn't bubble: listen on that element, or on a container with `{ capture: true }`. `event.detail` has `value`, `reason`, `event` and `source` (`keyboard`, `mouse`, `touch`, `pen`, `virtual`, `programmatic` or `agent`); `event.preventDefault()` cancels the change. Select, Tabs and Radio Group report `null` when nothing is chosen; a multiple Select and Accordion use arrays.
- **Name every control** with its label part (`ui-meter-label`, `ui-select-label`, `ui-popover-title`, `ui-field-label`) or `aria-label` when there is no visible text. Labels should be unique where they sit: the agent bridge finds a component by its label, and a label matches every label holding its words ("Tip" and "Custom tip" collide). Items and tabs are named by their visible text.
- **Style from state**: target `data-slot` (a root's is the component's name, like `switch`; a part's is `<component>-<part>`, like `select-trigger`) and state attributes like `data-open`, `data-checked`, `data-selected`, `data-highlighted`, `data-pressed`, `data-disabled`. Never inline styles for state, and never generated ids.
- **Theme web.css** by setting its tokens on `:root`: `--ui-background`, `--ui-foreground`, `--ui-muted`, `--ui-muted-foreground`, `--ui-border`, `--ui-input`, `--ui-primary`, `--ui-primary-foreground`, `--ui-destructive`, `--ui-ring`, `--ui-radius`, `--ui-spacing`, `--ui-font-size`, `--ui-font-sans`, `--ui-font-mono`. It follows the system's light and dark theme. Don't fight it with `!important`. Slider, Progress and Meter have `min-width: 12rem`; Accordion and Carousel `max-width: 28rem`. Chevrons and checks are drawn by web.css on the trigger and indicator parts, so don't add a text glyph next to them.
- **Check color**: text 4.5:1 against what's behind it; control edges, focus rings and state fills 3:1.
- **Don't hand-roll what UI SDK has.** A `div` with `role="listbox"`, `"tablist"`, `"switch"`, `"slider"`, `"radiogroup"`, `"dialog"` or `"menu"` beside UI SDK is almost always a mistake.

## Components in a visual

These are the elements a visual has, and the most used ones in an app. For each: what it is for, its entry, how its parts nest, an example, and its live properties and events (each component page in the installed docs has every attribute).

### Accordion: `@ui-sdk/web/accordion`

Show and hide sections of content from their headings.

```text
ui-accordion
├── ui-accordion-item
│   ├── ui-accordion-header
│   │   └── h3
│   │       └── ui-accordion-trigger
│   │           └── button
│   └── ui-accordion-panel
└── ui-accordion-item
    ├── ui-accordion-header
    │   └── h3
    │       └── ui-accordion-trigger
    │           └── button
    └── ui-accordion-panel
```

```html
<ui-accordion>
  <ui-accordion-item value="shipping">
    <ui-accordion-header>
      <h3>
        <ui-accordion-trigger><button>Shipping</button></ui-accordion-trigger>
      </h3>
    </ui-accordion-header>
    <ui-accordion-panel hidden
      >Orders arrive in five to seven days.</ui-accordion-panel
    >
  </ui-accordion-item>
</ui-accordion>
```

| Member | On | Description |
| --- | --- | --- |
| `value` property | `ui-accordion` | The open items, as an array. Setting it, or the `value` attribute, opens them without events |
| `api` property | `ui-accordion` | The controller (`.api`) |
| `valuechange` event | `ui-accordion` | `detail: { value, reason, event, source }` |
| `openchange` event | `ui-accordion-item` | `detail: { value: open, reason, event, source }`, before `valuechange` |
| `openchangecomplete` event | `ui-accordion-item` | `detail: { value: open }`, after the panel's animation |

### Avatar: `@ui-sdk/web/avatar`

Show an image with a fallback while it loads or if it fails.

```text
ui-avatar
├── img
└── ui-avatar-fallback
```

```html
<ui-avatar>
  <img src="/ada.png" alt="Ada Lovelace" />
  <ui-avatar-fallback>AL</ui-avatar-fallback>
</ui-avatar>
```

| Member | On | Description |
| --- | --- | --- |
| `loadingstatuschange` event | `ui-avatar` | `detail: { value, reason, event }`, when the status changes |
| `delay` attribute | `ui-avatar-fallback` | How long to wait before showing the fallback, in milliseconds |
| `debug` attribute | `ui-avatar` | Logs every status change with its reason |

### Button: `@ui-sdk/web/button`

Run an action, show that it's working, and keep it reachable when disabled.

```html
<ui-button><button>Save</button></ui-button>
```

| Event | Receives |
| --- | --- |
| `action` | `detail: { source, waitUntil(promise) }`. Pass a Promise to `waitUntil()` during dispatch to keep the button pending until it settles. |

### Carousel: `@ui-sdk/web/carousel`

Page through slides with native scrolling, keyboard controls, and optional rotation.

```text
ui-carousel
├── ui-carousel-viewport
│   └── ui-carousel-content
│       ├── ui-carousel-item
│       └── ui-carousel-item
├── ui-carousel-previous
│   └── button
└── ui-carousel-next
    └── button
```

```html
<ui-carousel aria-label="Featured">
  <ui-carousel-viewport>
    <ui-carousel-content>
      <ui-carousel-item>First slide</ui-carousel-item>
      <ui-carousel-item>Second slide</ui-carousel-item>
    </ui-carousel-content>
  </ui-carousel-viewport>
  <ui-carousel-previous><button>Previous</button></ui-carousel-previous>
  <ui-carousel-next><button>Next</button></ui-carousel-next>
</ui-carousel>
```

| Member | On | Description |
| --- | --- | --- |
| `page` property | `ui-carousel` | The current page. Setting it goes there |
| `playing` property | `ui-carousel` | Whether it rotates |
| `api` property | `ui-carousel` | The controller (`.api`) |
| `controller` property | `ui-carousel` | A controller from `createCarouselController()` |
| `pagechange` event | `ui-carousel` | `detail: { value: page, reason, event, source }` |
| `pagechangecomplete` event | `ui-carousel` | `detail: { value: page }`, once the slides come to rest |
| `playingchange` event | `ui-carousel` | `detail: { value: playing, reason, event, source }` |

### Checkbox: `@ui-sdk/web/checkbox`

Choose one or more options, individually or as a group.

```text
ui-checkbox
└── ui-checkbox-indicator
```

```html
<label>
  <ui-checkbox>
    <ui-checkbox-indicator aria-hidden="true">✓</ui-checkbox-indicator>
  </ui-checkbox>
  Accept terms and conditions
</label>
```

| Member | On | Description |
| --- | --- | --- |
| `checked` property, attribute | `ui-checkbox` | The checked state. The attribute sets where it starts, and is live |
| `api` property | `ui-checkbox` | The [controller] |
| `checkedchange` event | `ui-checkbox` | `detail: { value: checked, reason, event, source }` |
| `value` property, attribute | `ui-checkbox-group` | The checked values. The attribute is comma-separated, sets where it starts, and is live |
| `api` property | `ui-checkbox-group` | The [controller] |
| `valuechange` event | `ui-checkbox-group` | `detail: { value, reason, event, source }` |

### Collapsible: `@ui-sdk/web/collapsible`

Show and hide a panel, preserve its contents, and animate its height.

```text
ui-collapsible
├── ui-collapsible-trigger
│   └── button
└── ui-collapsible-panel
```

```html
<ui-collapsible>
  <ui-collapsible-trigger
    ><button>Order details</button></ui-collapsible-trigger
  >
  <ui-collapsible-panel hidden>2 × Linen shirt</ui-collapsible-panel>
</ui-collapsible>
```

| Member | On | Description |
| --- | --- | --- |
| `open` property, attribute | `ui-collapsible` | Whether the panel is open. The attribute sets where it starts, and is live |
| `api` property | `ui-collapsible` | The controller (`.api`) |
| `openchange` event | `ui-collapsible` | `detail: { value: open, reason, event, source }` |
| `openchangecomplete` event | `ui-collapsible` | `detail: { value: open }`, after the panel's animation |

### Field: `@ui-sdk/web/field`

Connect a form control to its label, description, and validation errors.

```text
ui-field
├── ui-field-label
├── ui-input
├── ui-field-description
└── ui-field-error
```

```html
<ui-field name="username">
  <ui-field-label>Username</ui-field-label>
  <ui-input>
    <input autocomplete="username" required />
  </ui-input>
  <ui-field-description>This is your public name.</ui-field-description>
  <ui-field-error></ui-field-error>
</ui-field>
```

### Listbox: `@ui-sdk/web/listbox`

Choose one or several options from an always-visible list.

```text
ui-listbox
├── ui-listbox-item
│   └── ui-listbox-item-indicator
└── ui-listbox-item
    └── ui-listbox-item-indicator
```

```html
<ui-listbox aria-label="Toppings" default-value="basil">
  <ui-listbox-item value="basil">
    Basil
    <ui-listbox-item-indicator>✓</ui-listbox-item-indicator>
  </ui-listbox-item>
  <ui-listbox-item value="olive">
    Olive
    <ui-listbox-item-indicator>✓</ui-listbox-item-indicator>
  </ui-listbox-item>
</ui-listbox>
```

| Member | On | Description |
| --- | --- | --- |
| `value` property | `ui-listbox` | The selected value. A string names items by key, comma-separated |
| `api` property | `ui-listbox` | The controller (`.api`) |
| `items` property | `ui-listbox` | The items as data |
| `valuechange` event | `ui-listbox` | `detail: { value, reason, event, source }` |
| `highlight` event | `ui-listbox` | `detail: { value, index, event }`: the option that has focus |

### Meter: `@ui-sdk/web/meter`

Show a measurement within a known range, such as storage used or an account quota.

```text
ui-meter
├── ui-meter-label
├── ui-meter-value
└── ui-meter-track
    └── ui-meter-indicator
```

```html
<ui-meter value="40">
  <ui-meter-label></ui-meter-label>
  <ui-meter-value></ui-meter-value>
  <ui-meter-track>
    <ui-meter-indicator></ui-meter-indicator>
  </ui-meter-track>
</ui-meter>
```

### Popover: `@ui-sdk/web/popover`

Edit or explore something beside its trigger.

```text
ui-popover
├── ui-popover-trigger
│   └── button
└── ui-popover-content
    ├── ui-popover-arrow
    ├── ui-popover-title
    ├── ui-popover-description
    └── ui-popover-close
        └── button
```

```html
<ui-popover>
  <ui-popover-trigger>
    <button>Share</button>
  </ui-popover-trigger>
  <ui-popover-content>
    <ui-popover-title>Share this document</ui-popover-title>
    <ui-popover-description
      >Anyone with the link can view it.</ui-popover-description
    >
    <ui-popover-close>
      <button>Done</button>
    </ui-popover-close>
  </ui-popover-content>
</ui-popover>
```

| Member | On | Description |
| --- | --- | --- |
| `open` property, attribute | `ui-popover` | Whether the popover is open. The attribute sets where it starts, and is live |
| `api` property | `ui-popover` | The controller (`.api`) |
| `openchange` event | `ui-popover` | `detail: { value: open, reason, event, source }` |
| `openchangecomplete` event | `ui-popover` | `detail: { value: open }`, after the animation |
| `payloadchange` event | `ui-popover` | `detail: { value: payload, reason, event, source }`, when the content's payload changes |
| `dismissattempt` event | `ui-popover` | `detail: { reason, event }`, when a dismissal was refused |
| `payload` property | `ui-popover-trigger` | Data for the content, read when the trigger connects |
| `for` attribute | `ui-popover-trigger` | The `id` of a popover the trigger opens from outside it |

### Progress: `@ui-sdk/web/progress`

Show a task’s progress, or an indeterminate state while its progress is unknown.

```text
ui-progress
├── ui-progress-label
├── ui-progress-value
└── ui-progress-track
    └── ui-progress-indicator
```

```html
<ui-progress value="40">
  <ui-progress-label></ui-progress-label>
  <ui-progress-value></ui-progress-value>
  <ui-progress-track>
    <ui-progress-indicator></ui-progress-indicator>
  </ui-progress-track>
</ui-progress>
```

### Radio: `@ui-sdk/web/radio`

Choose one option, move the selection with arrow keys, and submit it with a form.

```text
ui-radio-group
├── ui-radio
│   └── ui-radio-indicator
└── ui-radio
    └── ui-radio-indicator
```

```html
<ui-field>
  <ui-field-label>Shipping speed</ui-field-label>
  <ui-radio-group default-value="standard">
    <label>
      <ui-radio value="standard">
        <ui-radio-indicator></ui-radio-indicator>
      </ui-radio>
      Standard
    </label>
    <label>
      <ui-radio value="express">
        <ui-radio-indicator></ui-radio-indicator>
      </ui-radio>
      Express
    </label>
  </ui-radio-group>
</ui-field>
```

| Member | On | Description |
| --- | --- | --- |
| `value` property, attribute | `ui-radio-group` | The checked value. The attribute sets where it starts, and is live |
| `api` property | `ui-radio-group` | The controller (`.api`) |
| `valuechange` event | `ui-radio-group` | `detail: { value, reason, event, source }` |

### Rating: `@ui-sdk/web/rating`

Pick a score from a row of stars, whole or half, with a preview as the pointer moves over them.

```text
ui-rating
└── template
    └── ui-rating-item
```

```html
<ui-rating aria-label="Rating" default-value="3">
  <template>
    <ui-rating-item>
      <svg
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        stroke-width="2"
        aria-hidden="true"
      >
        <path
          d="M11.525 2.295a.53.53 0 0 1 .95 0l2.31 4.679a2.123 2.123 0 0 0 1.595 1.16l5.166.756a.53.53 0 0 1 .294.904l-3.736 3.638a2.123 2.123 0 0 0-.611 1.878l.882 5.14a.53.53 0 0 1-.771.56l-4.618-2.428a2.122 2.122 0 0 0-1.973 0L6.396 21.01a.53.53 0 0 1-.77-.56l.881-5.139a2.122 2.122 0 0 0-.611-1.879L2.16 9.795a.53.53 0 0 1 .294-.906l5.165-.755a2.122 2.122 0 0 0 1.597-1.16z"
        />
      </svg>
    </ui-rating-item>
  </template>
</ui-rating>
```

| Member | On | Description |
| --- | --- | --- |
| `value` property, attribute | `ui-rating` | The score, or `null`. The attribute sets where it starts, and is live |
| `api` property | `ui-rating` | The controller (`.api`) |
| `valuechange` event | `ui-rating` | `detail: { value, reason, event, source }` |

### Scroll Area: `@ui-sdk/web/scroll-area`

Add styled scrollbars, edge indicators, and follow-to-end behavior to native scrolling.

```text
ui-scroll-area
├── ui-scroll-area-viewport
│   └── ui-scroll-area-content
└── ui-scroll-area-scrollbar
    └── ui-scroll-area-thumb
```

```html
<ui-scroll-area>
  <ui-scroll-area-viewport role="region" aria-label="Release notes">
    <ui-scroll-area-content>Content to scroll</ui-scroll-area-content>
  </ui-scroll-area-viewport>
  <ui-scroll-area-scrollbar orientation="vertical">
    <ui-scroll-area-thumb></ui-scroll-area-thumb>
  </ui-scroll-area-scrollbar>
</ui-scroll-area>
```

### Segmented Control: `@ui-sdk/web/segmented-control`

Pick one of a few options from a row of buttons, with an indicator that slides to the choice.

```text
ui-segmented-control
├── ui-segmented-control-indicator
├── ui-segmented-control-item
└── ui-segmented-control-item
```

```html
<ui-segmented-control aria-label="View" default-value="list">
  <ui-segmented-control-indicator></ui-segmented-control-indicator>
  <ui-segmented-control-item value="list">List</ui-segmented-control-item>
  <ui-segmented-control-item value="grid">Grid</ui-segmented-control-item>
</ui-segmented-control>
```

| Member | On | Description |
| --- | --- | --- |
| `value` property, attribute | `ui-segmented-control` | The checked value. The attribute sets where it starts, and is live |
| `api` property | `ui-segmented-control` | The controller (`.api`) |
| `valuechange` event | `ui-segmented-control` | `detail: { value, reason, event, source }` |

### Select: `@ui-sdk/web/select`

Choose one value or several from a popup list.

```text
ui-select
├── ui-select-label
├── ui-select-trigger
│   └── button
│       └── ui-select-value
└── ui-select-content
    ├── ui-select-item
    └── ui-select-item
```

```html
<ui-select placeholder="Select a role">
  <ui-select-label>Role</ui-select-label>
  <ui-select-trigger>
    <button>
      <ui-select-value></ui-select-value>
    </button>
  </ui-select-trigger>
  <ui-select-content>
    <ui-select-item value="viewer">Viewer</ui-select-item>
    <ui-select-item value="editor">Editor</ui-select-item>
  </ui-select-content>
</ui-select>
```

| Member | On | Description |
| --- | --- | --- |
| `value` property | `ui-select` | The selected value. Setting it selects, as a controller would |
| `open` property, attribute | `ui-select` | Whether the list is open. The attribute sets where it starts |
| `api` property | `ui-select` | The [controller](#controller-1) |
| `valuechange` event | `ui-select` | `detail: { value, reason, event, source }` |
| `openchange` event | `ui-select` | `detail: { value: open, reason, event, source }` |
| `openchangecomplete` event | `ui-select` | `detail: { value: open }`, after the animation |
| `highlight` event | `ui-select` | `detail: { value, index, event }` |
| `query` property | `ui-select` | The search text |
| `querychange` event | `ui-select` | `detail: { value: query, reason, event, source, composing }`, `composing` true while an input method composes |
| `loadmore` event | `ui-select` | When the last item is reached |
| `dismissattempt` event | `ui-select` | `detail: { reason, event }`, when a dismissal was refused |
| `ui-select-scroll-up-arrow`, `ui-select-scroll-down-arrow` | `ui-select-content` | First and last in the content, around a `ui-select-list` that holds the items: resting the pointer scrolls a long list; each hides while the list can't scroll further |
| `for` attribute | `ui-select-trigger` | The `id` of a select the trigger opens from outside it |

### Separator: `@ui-sdk/web/separator`

Divide groups of content with a horizontal or vertical line.

```html
<section>
  <h2>Hollis Grant</h2>
  <ui-separator></ui-separator>
  <p>Designs the billing and onboarding flows.</p>
</section>
```

### Slider: `@ui-sdk/web/slider`

Adjust a number or a range with draggable thumbs and keyboard controls.

```text
ui-slider
├── ui-slider-value
└── ui-slider-control
    └── ui-slider-track
        ├── ui-slider-indicator
        └── ui-slider-thumb
```

```html
<ui-slider default-value="50">
  <ui-slider-value></ui-slider-value>
  <ui-slider-control>
    <ui-slider-track>
      <ui-slider-indicator></ui-slider-indicator>
      <ui-slider-thumb aria-label="Volume"></ui-slider-thumb>
    </ui-slider-track>
  </ui-slider-control>
</ui-slider>
```

| Member | On | Description |
| --- | --- | --- |
| `value` property, attribute | `ui-slider` | The value. The attribute sets it as text, like `"40"` or `"20/80"` |
| `thumb-alignment` attribute | `ui-slider` | `center` (the default) or `edge`, which keeps the thumb inside the track at the ends |
| `format` property | `ui-slider` | `Intl.NumberFormat` options or a function, for the value's text |
| `api` property | `ui-slider` | The controller (`.api`) |
| `valuechange` event | `ui-slider` | `detail: { value, reason, thumb, event, source }`, on every step |
| `valuecommit` event | `ui-slider` | `detail: { value, reason, thumb, event, source }`, once the interaction ends |

### Switch: `@ui-sdk/web/switch`

Turn a setting on or off.

```text
ui-switch
└── ui-switch-thumb
```

```html
<label>
  Airplane mode
  <ui-switch>
    <ui-switch-thumb></ui-switch-thumb>
  </ui-switch>
</label>
```

| Member | On | Description |
| --- | --- | --- |
| `checked` property, attribute | `ui-switch` | Whether the switch is on. The attribute sets where it starts, and is live |
| `api` property | `ui-switch` | The controller (`.api`) |
| `checkedchange` event | `ui-switch` | `detail: { value: checked, reason, event, source }` |

### Tabs: `@ui-sdk/web/tabs`

Switch between related panels with one tab selected at a time.

```text
ui-tabs
├── ui-tabs-list
│   ├── ui-tabs-tab
│   │   └── button
│   └── ui-tabs-tab
│       └── button
├── ui-tabs-panel
└── ui-tabs-panel
```

```html
<ui-tabs default-value="account">
  <ui-tabs-list aria-label="Settings">
    <ui-tabs-tab value="account"
      ><button type="button">Account</button></ui-tabs-tab
    >
    <ui-tabs-tab value="password"
      ><button type="button">Password</button></ui-tabs-tab
    >
  </ui-tabs-list>
  <ui-tabs-panel value="account">Manage your profile.</ui-tabs-panel>
  <ui-tabs-panel value="password">Choose a new password.</ui-tabs-panel>
</ui-tabs>
```

| Member | On | Description |
| --- | --- | --- |
| `value` property, attribute | `ui-tabs` | The selected tab. Setting either selects a tab |
| `api` property | `ui-tabs` | The controller (`.api`) |
| `valuechange` event | `ui-tabs` | `detail: { value, reason, event, source }` |

### Timeline: `@ui-sdk/web/timeline`

Show dated events in order, like an activity feed, a changelog or an order's progress, with arrow keys between them.

```text
ui-timeline
├── ui-timeline-item
│   ├── ui-timeline-marker
│   ├── ui-timeline-connector
│   ├── ui-timeline-title
│   ├── ui-timeline-time
│   │   └── time
│   └── ui-timeline-description
└── ui-timeline-item
```

```html
<ui-timeline aria-label="Activity">
  <ui-timeline-item>
    <ui-timeline-marker></ui-timeline-marker>
    <ui-timeline-connector></ui-timeline-connector>
    <ui-timeline-title>Deployed to production</ui-timeline-title>
    <ui-timeline-time>
      <time datetime="2026-11-10T14:32">2:32 PM</time>
    </ui-timeline-time>
    <ui-timeline-description>Version 2.4.1 is live.</ui-timeline-description>
  </ui-timeline-item>
</ui-timeline>
```

### Toggle: `@ui-sdk/web/toggle`

Keep a button pressed, or group toggles with a shared value and arrow-key navigation.

```text
ui-toggle
└── button
    └── ui-toggle-icon
```

```html
<ui-toggle>
  <button aria-label="Star">
    <ui-toggle-icon><svg aria-hidden="true">…</svg></ui-toggle-icon>
  </button>
</ui-toggle>
```

| Member | On | Description |
| --- | --- | --- |
| `pressed` property, attribute | `ui-toggle` | Whether the toggle is pressed. The attribute sets where it starts, and is live |
| `api` property | `ui-toggle` | The [controller] |
| `pressedchange` event | `ui-toggle` | `detail: { value: pressed, reason, event, source }`. In a group, it fires before the group's `valuechange`, and can cancel it |
| `value` property | `ui-toggle-group` | The pressed toggles' values. Setting it presses toggles |
| `api` property | `ui-toggle-group` | The [controller] |
| `valuechange` event | `ui-toggle-group` | `detail: { value, reason, event, source }` |

### Tooltip: `@ui-sdk/web/tooltip`

Name a control or add a short hint on hover and keyboard focus.

```text
ui-tooltip
├── ui-tooltip-trigger
│   └── button
└── ui-tooltip-content
    ├── ui-tooltip-arrow
    └── ui-tooltip-shortcut
```

```html
<ui-tooltip>
  <ui-tooltip-trigger><button>Share</button></ui-tooltip-trigger>
  <ui-tooltip-content>Anyone with the link can view</ui-tooltip-content>
</ui-tooltip>
```

| Member | On | Description |
| --- | --- | --- |
| `open` property, attribute | `ui-tooltip` | Whether the tooltip is open. The attribute sets where it starts, and is live |
| `api` property | `ui-tooltip` | The controller (`.api`) |
| `openchange` event | `ui-tooltip` | `detail: { value: open, reason, event }` |
| `openchangecomplete` event | `ui-tooltip` | `detail: { value: open }`, after the animation |
| `payloadchange` event | `ui-tooltip` | `detail: { value: payload, reason, event }`, when the content's payload changes |
| `payload` property | `ui-tooltip-trigger` | Data for the content |
| `for` attribute | `ui-tooltip-trigger` | The `id` of a tooltip the trigger shows from outside it |

## More components in an app

A web app can import these too (not in a visual), each from `@ui-sdk/web/<name>` or `@ui-sdk/react/<name>`; read its page in the installed `docs/components/` before using it:

- **Forms**: `input`, `textarea`, `label`, `number-input` (for money, a step of 0.01), `password-input`, `otp-input`, `file-input`, `date-input`, `date-picker`, `time-input`, `calendar`, `color-picker`, `token-input`.
- **Choosing and searching**: `combobox` (search a list and choose), `autocomplete` (free text with suggestions), `command` (search and run commands), `trigger-menu` (suggestions after @, / or #), `tree`.
- **Overlays and actions**: `dialog`, `alert-dialog` (confirm before an action), `drawer`, `menu`, `menubar`, `hover-card`, `toast`, `toolbar`.
- **Layout and data**: `navigation-menu`, `pagination`, `resizable`, `image-cropper`, `waterfall`, `preferences`.
- **The agent bridge**: `@ui-sdk/web/agent` or `@ui-sdk/react/agent` (createAgent, registerTools, agentTools).
