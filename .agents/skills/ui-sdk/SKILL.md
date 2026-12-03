---
name: ui-sdk
description: How to build with UI SDK (@ui-sdk/react and @ui-sdk/core, version 0.1.0-beta.17), the component library Jarvis draws with. Use it before drawing a visual with window.UI components, before building a web app for the user with UI SDK, and when changing app/ code that uses @ui-sdk/*. Covers which components exist, how their parts nest, their props, state and styling, and how to make what you build readable and operable by an agent.
---

# UI SDK

UI SDK (`@ui-sdk/react` with `@ui-sdk/core`, from vercel-labs/ui) is a library of UI behaviors: keyboard navigation, focus, selection, popups and the ARIA they need. Its React components are built from those behaviors and render no styles of their own; `@ui-sdk/core/web.css` gives them a default look. Every component can also be read and operated by an agent through UI SDK's agent bridge (`createAgent`).

This skill is written for version **0.1.0-beta.17** of both packages. The library is in beta and changes between versions: where the installed types or docs disagree with this page, they win.

## Where you use it

### 1. A visual (show_visual)

A visual runs in an isolated frame with no network, no imports and no bundler. Everything is already loaded as globals:

- `UI`: the components listed under "Components in a visual" below, by name (`UI.Tabs`, `UI.MeterTrack`, ...). Nothing else from UI SDK is there: no Dialog, Menu, Input, Field, Combobox or agent module.
- `html`: htm bound to `React.createElement`, in place of JSX. A component goes in as `<${UI.Button}>`, a closing tag can be `<//>`, and props take `${...}`.
- `React`, `ReactDOM`, and `render(element)`, which draws into the body's `#root` (made if missing).
- web.css is already applied, so components look right with no CSS of your own.

```html
<div id="root"></div>
<script>
  const { Tabs, TabsList, TabsTab, TabsPanel, Meter, MeterLabel, MeterValue, MeterTrack, MeterIndicator, Slider, SliderValue, SliderControl, SliderTrack, SliderIndicator, SliderThumb } = UI;

  function Usage() {
    const [limit, setLimit] = React.useState(80);
    return html`
      <${Tabs} defaultValue="disk">
        <${TabsList} aria-label="Usage">
          <${TabsTab} value="disk">Disk<//>
          <${TabsTab} value="limit">Limit<//>
        <//>
        <${TabsPanel} value="disk">
          <${Meter} value=${68}>
            <${MeterLabel}>Disk used<//>
            <${MeterValue} />
            <${MeterTrack}><${MeterIndicator} /><//>
          <//>
        <//>
        <${TabsPanel} value="limit">
          <${Slider} value=${limit} onValueChange=${setLimit} min=${0} max=${100}>
            <${SliderValue} />
            <${SliderControl}><${SliderTrack}><${SliderIndicator} /><${SliderThumb} aria-label="Warn at" /><//><//>
          <//>
        <//>
      <//>`;
  }

  render(html`<${Usage} />`);
</script>
```

- Hooks work inside your own function components (`React.useState`), as above.
- Name every control (a label part or `aria-label`): visual_read, visual_query and visual_act find components by that name, and the values the user changes reach you under it.
- Only UI SDK components are seen by the agent bridge. A plain `<button>` or `<input>` is invisible to visual_read and visual_act; use `UI.Button` and the other parts.
- `data-agent-confirm="<what it does>"` on an element means Jarvis can never change it through visual_act (there is nobody in the frame to ask), so use it only for what the user must do by hand.
- A visual has no Field or Input. For text entry, ask in your reply or with show_ui instead.

### 2. A web app built for the user

In a project with a build step, install both packages with the project's package manager (`@ui-sdk/react` and `@ui-sdk/core`, the same version), and React 19.

- Import each component from its own entry: `import { Select, SelectTrigger } from "@ui-sdk/react/select"`. Never from the package root, never `@ui-sdk/core/internal/*`.
- For the default look, import `@ui-sdk/core/web.css` once, and put `@layer ui-sdk;` at the top of the global stylesheet (above `@import "tailwindcss"` if there is one).
- The installed docs are the full reference for every component: `node_modules/@ui-sdk/react/docs/llms.txt` is the index; read only the component pages you need (`docs/components/<name>.md`). `docs/core.md` is over 300 KB: search it by heading, never read it whole. The `.d.ts` files are the API; don't read compiled `dist/*.js`.
- Make it operable by Jarvis: create the bridge once, in client code only, and expose it as WebMCP tools, so that browser_tools and browser_call_tool can work the app:

  ```ts
  import { createAgent, registerTools } from "@ui-sdk/react/agent"

  const agent = createAgent()
  // Steps on data-agent-confirm elements need the user: refuse them here.
  registerTools(agent, { allow: (step) => !step.confirm })
  ```

  `agent.snapshot()` lists the components with their state and actions, `agent.query({ text, within, kind })` finds components and list items, and `agent.act({ steps })` runs steps like `{ ref: "Project name", action: "setValue", args: ["Atlas"] }`.
- Mark what needs a person: `data-agent-confirm="<what it does, for the person asked>"` on delete, pay or send (on the confirming button, not the trigger that opens a dialog), `data-agent-secret` on a field an agent may fill but never read, `data-agent-hidden` on a region an agent must not see.
- Keep app state in the change callbacks (`onValueChange` and the others), not in DOM listeners: an agent's change calls the component's API and never fires `onClick` or `onKeyDown`. `details.source === "agent"` tells an agent's change apart.

### 3. Jarvis's own app (when working on its repository)

In that repository, `app/` imports components from their entries and uses web.css. `app/visual-runtime.ts` decides what `window.UI` holds in a visual: a component added there must also be added to "Components in a visual" below, and the show_visual tool's description lists the main ones. The type definitions are in `node_modules/@ui-sdk/react/` and `node_modules/@ui-sdk/core/`.

## Rules for every use

- **One shape.** A root holds the state, and its parts nest as the component's composition shows. Parts find their root through context, so your own layout elements can sit between them.
- **Change the element with `render`**, like `<MenuItem render={<a href="/settings" />}>`, never an `as` prop. The part's attributes, handlers and ref pass to that element.
- **Default or controlled.** `defaultValue` (or `defaultOpen`, `defaultChecked`, `defaultPressed`) to start, or `value` with `onValueChange(value, details)` to control it. `details` has `reason`, `source` (`keyboard`, `mouse`, `touch`, `pen`, `virtual`, `programmatic` or `agent`) and `cancel()`, which stops the change. Select, Tabs and RadioGroup report `null` when nothing is chosen; a multiple Select, Accordion and ToggleGroup use arrays.
- **Read the state** by passing a function as `children`: `${(state) => state.pressed ? "On" : "Off"}`.
- **Name every control** with its label part (`MeterLabel`, `SelectLabel`, `PopoverTitle`) or `aria-label` when there is no visible text. Labels should be unique where they sit: the agent bridge finds a component by its label, and a label matches every label holding its words ("Tip" and "Custom tip" collide). Items and tabs are named by their visible text.
- **Style from state**: target `data-slot` (a root's is the component's name, like `switch`; a part's is `<component>-<part>`, like `select-trigger`) and state attributes like `data-open`, `data-checked`, `data-selected`, `data-highlighted`, `data-pressed`, `data-disabled`. Never inline styles for state, and never generated ids.
- **Theme web.css** by setting its tokens on `:root`: `--ui-background`, `--ui-foreground`, `--ui-muted`, `--ui-muted-foreground`, `--ui-border`, `--ui-input`, `--ui-primary`, `--ui-primary-foreground`, `--ui-destructive`, `--ui-ring`, `--ui-radius`, `--ui-spacing`, `--ui-font-size`, `--ui-font-sans`, `--ui-font-mono`. It follows the system's light and dark theme. Don't fight it with `!important`. Slider, Progress and Meter have `min-width: 12rem`; Accordion and Carousel `max-width: 28rem`. Chevrons and checks are drawn by web.css on the trigger and indicator parts, so don't add a text glyph next to them.
- **Check color**: text 4.5:1 against what's behind it; control edges, focus rings and state fills 3:1.
- **Key lists by value or id**, never by index.
- **Don't hand-roll what UI SDK has.** A `div` with `role="listbox"`, `"tablist"`, `"switch"`, `"slider"`, `"radiogroup"`, `"dialog"` or `"menu"` beside UI SDK is almost always a mistake.

## Components in a visual

These are the components `window.UI` holds in a visual, and the most used ones in an app. For each: what it is for, its entry (for an app), how its parts nest, and its main props (each part also takes the usual HTML attributes, `render` and `className`). Callbacks are `(value, details) => void` unless shown otherwise.

### Accordion: `@ui-sdk/react/accordion`

Show and hide sections of content from their headings.

```text
Accordion
├── AccordionItem
│   ├── AccordionHeader
│   │   └── AccordionTrigger
│   └── AccordionPanel
└── AccordionItem
    ├── AccordionHeader
    │   └── AccordionTrigger
    └── AccordionPanel
```

`Accordion`:
- `value?` (`T[]`): The open items' values.
- `defaultValue?` (`T[]`): The items open at first, when uncontrolled.
- `onValueChange?` (`(value, details) => void`): Runs when items want to open or close.
- `multiple?` (`boolean`): Whether several items can be open at once.
- `collapsible?` (`boolean`): Whether the open item can close when only one may be open.
- `disabled?` (`boolean`): Stops every item from opening or closing.

`AccordionItem`:
- `disabled?` (`boolean`): Stops the item from opening or closing.
- `onOpenChange?` (`(open, details) => void`): Runs before the item opens or closes, before the accordion's `onValueChange`.
- `value?` (`T`): Identifies the item.

`AccordionTrigger`:
- `disabled?` (`boolean`): Stops this trigger from opening or closing the item.

### Avatar: `@ui-sdk/react/avatar`

Show an image with a fallback while it loads or if it fails.

```text
Avatar
├── AvatarImage
└── AvatarFallback
```

`AvatarFallback`:
- `delay?` (`number`): How long to wait, in milliseconds, before showing the fallback, so a fast image appears without the fallback flashing first.

### Button: `@ui-sdk/react/button`

Run an action, show that it's working, and keep it reachable when disabled.

`Button`:
- `disabled?` (`boolean`): Stops presses.
- `type?` (`"button" | "reset" | "submit"`): What a native button does in a form: `"submit"` submits it and `"reset"` resets it.

### Carousel: `@ui-sdk/react/carousel`

Page through slides with native scrolling, keyboard controls, and optional rotation.

```text
Carousel
├── CarouselViewport
│   └── CarouselContent
│       ├── CarouselItem
│       └── CarouselItem
├── CarouselPrevious
└── CarouselNext
```

`Carousel`:
- `page?` (`number`): The current page, from 1.
- `defaultPage?` (`number`): The page it starts on, from 1, when uncontrolled.
- `onPageChange?` (`(page, details) => void`): Runs when the page wants to change.
- `playing?` (`boolean`): Whether it rotates through the pages on its own.
- `defaultPlaying?` (`boolean`): Whether it starts rotating, when uncontrolled.
- `interval?` (`number`): How long each page shows while rotating, in ms.
- `orientation?` (`CarouselOrientation`): Which way the slides scroll, and which arrow keys page.
- `align?` (`CarouselAlign`): Where a page lines up in the viewport.
- `slidesPerPage?` (`CarouselSlidesPerPage`): How many slides one page holds: Next moves this many, and each indicator stands for this many.
- `loop?` (`boolean`): Whether the slides go round: Next on the last page goes to the first, which comes in after the last, and a swipe back from the first page reaches the last.
- `drag?` (`boolean`): Whether swiping, dragging and scrolling move the slides.

`CarouselIndicator`:
- `page?` (`number`): The page it shows and selects, from 1.

### Checkbox: `@ui-sdk/react/checkbox`

Choose one or more options, individually or as a group.

```text
Checkbox
└── CheckboxIndicator
```

`Checkbox`:
- `checked?` (`CheckedState`): Whether it's checked.
- `defaultChecked?` (`CheckedState`): Whether it's checked at first, when uncontrolled.
- `onCheckedChange?` (`(checked, details) => void`): Runs when a user or a form reset wants to change it.
- `disabled?` (`boolean`): Disables it like a native control: it can't be focused or changed, and isn't submitted.
- `readOnly?` (`boolean`): Keeps it focusable and submitted, but stops changes.
- `required?` (`boolean`): Blocks form submission until it's checked, with the browser's own message.
- `value?` (`string`): What it submits while checked.
- `parent?` (`boolean`): Makes it the parent of its group: it checks or unchecks every checkbox in the group, and shows checked, unchecked or indeterminate from them.

`CheckboxGroup`:
- `value?` (`T[]`): The checked checkboxes' values.
- `defaultValue?` (`T[]`): The values checked at first, when uncontrolled.
- `onValueChange?` (`(value, details) => void`): Runs when a user or a form reset wants to change the value.
- `disabled?` (`boolean`): Disables every checkbox in the group, and leaves them out of the form.
- `readOnly?` (`boolean`): Makes every checkbox in the group read-only: focusable and submitted, but presses don't change it.
- `required?` (`boolean`): Blocks form submission until at least one checkbox is checked, with the browser's own message.

### Collapsible: `@ui-sdk/react/collapsible`

Show and hide a panel, preserve its contents, and animate its height.

```text
Collapsible
├── CollapsibleTrigger
└── CollapsiblePanel
```

`Collapsible`:
- `open?` (`boolean`): Whether the panel is open.
- `defaultOpen?` (`boolean`): Whether the panel is open at first, when uncontrolled.
- `onOpenChange?` (`(open, details) => void`): Runs when the panel wants to open or close.
- `disabled?` (`boolean`): Stops the trigger from opening or closing the panel.

### Listbox: `@ui-sdk/react/listbox`

Choose one or several options from an always-visible list.

```text
Listbox
├── ListboxItem
│   └── ListboxItemIndicator
└── ListboxItem
    └── ListboxItemIndicator
```

`Listbox`:
- `activation?` (`"automatic" | "manual"`): Whether the selection follows focus.
- `deselectable?` (`boolean`): Whether pressing the selected item of a single listbox unselects it, so nothing is selected.
- `orientation?` (`"horizontal" | "vertical"`): Which arrow keys move between items.
- `loop?` (`boolean`): Whether arrow keys wrap from the last item to the first.
- `items?` (`ListData<T>`): The items as data.
- `disabled?` (`boolean`): Disables the listbox like a native control: its items can't be focused or chosen, and the value isn't submitted.
- `readOnly?` (`boolean`): Keeps the listbox focusable and its value submitted, but stops changes.
- `required?` (`boolean`): Blocks form submission until a value is selected, with the browser's own message.
- `multiple?` (`boolean`): Whether several items can be selected.
- `value?` (`T | T[] | null`): The selected value.
- `defaultValue?` (`T | T[] | null`): The value selected at first, when uncontrolled.
- `onValueChange?` (`(value, details) => void`): Runs when a user, a form reset or a controller wants to change the value.

`ListboxItem`:
- `value` (`T`): What the value becomes when the item is chosen.
- `label?` (`string`): The text typing finds, when the content isn't plain text.
- `disabled?` (`boolean`): Keeps the item from being chosen.

### Meter: `@ui-sdk/react/meter`

Show a measurement within a known range, such as storage used or an account quota.

```text
Meter
├── MeterLabel
├── MeterValue
└── MeterTrack
    └── MeterIndicator
```

`Meter`:
- `min?` (`number`): The lowest value.
- `max?` (`number`): The highest value.
- `format?` (`NumberFormat`): How the value reads, for screen readers and the Value part: `Intl.NumberFormat` options, or a function of the value.
- `value` (`number`): The reading, between `min` and `max`.

### Popover: `@ui-sdk/react/popover`

Edit or explore something beside its trigger.

```text
Popover
├── PopoverTrigger
└── PopoverContent
    ├── PopoverArrow
    ├── PopoverTitle
    ├── PopoverDescription
    └── PopoverClose
```

`Popover`:
- `open?` (`boolean`): Whether the popover is open.
- `defaultOpen?` (`boolean`): Whether the popover starts open, when uncontrolled.
- `onOpenChange?` (`(open, details) => void`): Runs when the popover wants to open or close.
- `openOnHover?` (`boolean`): Whether resting the pointer on the trigger opens the popover.
- `delay?` (`number`): Milliseconds the pointer rests on the trigger before the popover opens, with `openOnHover`.
- `closeDelay?` (`number`): Milliseconds before the popover closes once the pointer leaves it and its trigger, with `openOnHover`.

`PopoverTrigger`:
- `disabled?` (`boolean`): Stops the trigger from opening the popover.
- `shortcut?` (`string`): A keyboard shortcut that presses the trigger, like `"mod+i"`.

`PopoverContent`:
- `side?` (`Side`): Which side of the anchor the popup opens on.
- `align?` (`Align`): How the popup lines up with the anchor along that side.
- `sideOffset?` (`number`): Gap between the anchor and the popup, in pixels.
- `inline?` (`boolean`): Renders the popover where it is in the page instead of above it, inside its parent's layout and stacking, and leaves placing it to your CSS: `side`, `align` and the offsets don't apply.

`PopoverShortcut`:
- `shortcut?` (`string`): The keys to show.

### Progress: `@ui-sdk/react/progress`

Show a task’s progress, or an indeterminate state while its progress is unknown.

```text
Progress
├── ProgressLabel
├── ProgressValue
└── ProgressTrack
    └── ProgressIndicator
```

`Progress`:
- `min?` (`number`): The lowest value.
- `max?` (`number`): The highest value.
- `format?` (`NumberFormat`): How the value reads, for screen readers and the Value part: `Intl.NumberFormat` options, or a function of the value.
- `value?` (`number | null`): How far the task has come, between `min` and `max`.

### Radio: `@ui-sdk/react/radio`

Choose one option, move the selection with arrow keys, and submit it with a form.

```text
RadioGroup
├── Radio
│   └── RadioIndicator
└── Radio
    └── RadioIndicator
```

`RadioGroup`:
- `value?` (`T | null`): The checked radio's value.
- `defaultValue?` (`T | null`): The radio checked at first, when uncontrolled.
- `onValueChange?` (`(value, details) => void`): Runs when a user or a form reset wants to change the value.
- `disabled?` (`boolean`): Disables every radio like native ones: they can't be focused or changed, and the value isn't submitted.
- `readOnly?` (`boolean`): Keeps the items focusable and the value submitted, but stops changes.
- `required?` (`boolean`): Blocks form submission until an item is checked, with the browser's own message.
- `loop?` (`boolean`): Whether arrow keys wrap from the last item to the first.

`Radio`:
- `value` (`string`): What the group's value becomes when this item is checked.
- `disabled?` (`boolean`): Skips the item, like a disabled native radio: arrow keys pass it and it can't be focused or checked.

### Rating: `@ui-sdk/react/rating`

Pick a score from a row of stars, whole or half, with a preview as the pointer moves over them.

```text
Rating
└── RatingItem
```

`Rating`:
- `value?` (`number | null`): The score.
- `defaultValue?` (`number | null`): The score at first, when uncontrolled.
- `onValueChange?` (`(value, details) => void`): Runs when a user or a form reset wants to change the score.
- `max?` (`number`): How many stars there are.
- `step?` (`number`): The smallest change, as a fraction of a star: `0.5` makes half stars, each half its own radio.
- `deselectable?` (`boolean`): Lets a press on the checked star clear the score.
- `disabled?` (`boolean`): Disables every star: they can't be focused or changed, and the score isn't submitted.
- `readOnly?` (`boolean`): Shows the score as an image, named by `getValueLabel`, that can't be changed.
- `required?` (`boolean`): Blocks form submission until there's a score, with the browser's own message.
- `loop?` (`boolean`): Whether arrow keys wrap from the last star to the first.

### Scroll Area: `@ui-sdk/react/scroll-area`

Add styled scrollbars, edge indicators, and follow-to-end behavior to native scrolling.

```text
ScrollArea
├── ScrollAreaViewport
│   └── ScrollAreaContent
└── ScrollAreaScrollbar
    └── ScrollAreaThumb
```

`ScrollArea`:
- `type?` (`ScrollAreaType`): When the scrollbars show: "auto" whenever the content overflows, "always" even when it doesn't, "scroll" while scrolling, and "hover" while scrolling or while the pointer is over the scroll area.
- `stickToEnd?` (`boolean`): Keeps the end in view while the content grows, like a chat or streamed output: it starts at the bottom and stays there.

`ScrollAreaScrollbar`:
- `orientation?` (`"horizontal" | "vertical"`): The axis the scrollbar scrolls.

### Segmented Control: `@ui-sdk/react/segmented-control`

Pick one of a few options from a row of buttons, with an indicator that slides to the choice.

```text
SegmentedControl
├── SegmentedControlIndicator
├── SegmentedControlItem
└── SegmentedControlItem
```

`SegmentedControl`:
- `value?` (`T | null`): The checked item's value.
- `defaultValue?` (`T | null`): The item checked at first, when uncontrolled.
- `onValueChange?` (`(value, details) => void`): Runs when a user or a form reset wants to change the value.
- `disabled?` (`boolean`): Disables every item: they can't be focused or changed, and the value isn't submitted.
- `readOnly?` (`boolean`): Keeps the items focusable and the value submitted, but stops changes.
- `required?` (`boolean`): Blocks form submission until an item is checked, with the browser's own message.
- `loop?` (`boolean`): Whether arrow keys wrap from the last item to the first.
- `orientation?` (`SegmentedControlOrientation`): Which way the items run, for styling and for screen readers.

`SegmentedControlItem`:
- `value` (`string`): What the value becomes when this item is checked.
- `disabled?` (`boolean`): Skips the item, like a disabled native radio: arrow keys pass it and it can't be focused or checked.

### Select: `@ui-sdk/react/select`

Choose one value or several from a popup list.

```text
Select
├── SelectLabel
├── SelectTrigger
│   └── SelectValue
└── SelectContent
    ├── SelectItem
    └── SelectItem
```

`Select`:
- `open?` (`boolean`): Whether the list is open.
- `defaultOpen?` (`boolean`): Whether the list starts open, when uncontrolled.
- `onOpenChange?` (`(open, details) => void`): Runs when the list wants to open or close.
- `items?` (`ListData<T>`): The items as data.
- `placeholder?` (`string`): What the value shows while nothing is selected.
- `loop?` (`boolean`): Whether arrow keys wrap from the last item to the first.
- `disabled?` (`boolean`): Disables the select like a native one: it can't be focused or changed, and the value isn't submitted.
- `readOnly?` (`boolean`): Keeps the select focusable and its value submitted, but stops changes.
- `required?` (`boolean`): Blocks form submission until a value is selected, with the browser's own message.
- `multiple?` (`boolean`): Whether several items can be selected.
- `value?` (`T | T[] | null`): The selected value.
- `defaultValue?` (`T | T[] | null`): The value selected at first, when uncontrolled.
- `onValueChange?` (`(value, details) => void`): Runs when a user, a form reset or a controller wants to change the value.

`SelectTrigger`:
- `disabled?` (`boolean`): Stops the trigger from opening the list.

`SelectValue`:
- `placeholder?` (`string`): What shows while nothing is selected.
- `maxLabels?` (`number`): With `multiple`, how many labels show before the rest are counted, as in "Apple, Banana and 2 more", joined the way the page's language joins lists, or in English with the default `getMoreLabel`.

`SelectContent`:
- `side?` (`Side`): Which side of the anchor the popup opens on.
- `align?` (`Align`): How the popup lines up with the anchor along that side.
- `sideOffset?` (`number`): Gap between the anchor and the popup, in pixels.
- `alignItemWithTrigger?` (`boolean`): Whether the list overlaps the trigger so the selected item sits on it, like a native select on macOS.

`SelectItem`:
- `label?` (`string`): The text the trigger shows and typing finds, when the content isn't plain text.
- `disabled?` (`boolean`): Keeps the item from being chosen.
- `value` (`T`): What the value becomes when the item is chosen.

`items` entries (Items as Data):
- `value` (`T`): Identifies the item, and is what choosing it reports.
- `label` (`string`): The text shown and matched by typeahead and filtering.
- `keywords?` (`string[]`): More words filtering matches, like `["team"]` for a plan called Pro.
- `disabled?` (`boolean`): Keeps the item from being chosen.

### Separator: `@ui-sdk/react/separator`

Divide groups of content with a horizontal or vertical line.

`Separator`:
- `orientation?` (`SeparatorOrientation`): Which way the line runs.
- `decorative?` (`boolean`): Hides the separator from assistive technology with `role="none"`, for a line that's only visual.

### Slider: `@ui-sdk/react/slider`

Adjust a number or a range with draggable thumbs and keyboard controls.

```text
Slider
├── SliderValue
└── SliderControl
    └── SliderTrack
        ├── SliderIndicator
        └── SliderThumb
```

`Slider`:
- `value?` (`Value`): The value: a number for one thumb, or an array with one number per thumb, like `[20, 80]` for a range.
- `defaultValue?` (`Value`): The value at first, when uncontrolled.
- `onValueChange?` (`(value, details) => void`): Runs while the value changes: on every step of a drag or a key.
- `onValueCommit?` (`(value, details) => void`): Runs once an interaction that changed the value ends: the pointer lifts, the key comes up, or a screen reader adjusts it.
- `min?` (`number`): The lowest value.
- `max?` (`number`): The highest value.
- `step?` (`number`): How far one step moves, from `min`.
- `orientation?` (`"horizontal" | "vertical"`): The slider's axis.
- `disabled?` (`boolean`): Disables it like a native control: thumbs can't be focused or moved, and nothing is submitted.
- `readOnly?` (`boolean`): Keeps it focusable and submitted, but stops drags, keys and screen reader adjustments from changing it.
- `required?` (`boolean`): Marks it required, with `data-required`.
- `format?` (`NumberFormat`): How values read, for screen readers and `SliderValue`: `Intl.NumberFormat` options, like `{ style: "currency", currency: "EUR" }`, or a function of the value.

### Switch: `@ui-sdk/react/switch`

Turn a setting on or off.

```text
Switch
└── SwitchThumb
```

`Switch`:
- `checked?` (`boolean`): Whether it's checked.
- `defaultChecked?` (`boolean`): Whether it's checked at first, when uncontrolled.
- `onCheckedChange?` (`(checked, details) => void`): Runs when a user or a form reset wants to change it.
- `disabled?` (`boolean`): Disables it like a native control: it can't be focused or changed, and isn't submitted.
- `readOnly?` (`boolean`): Keeps it focusable and submitted, but stops changes.
- `required?` (`boolean`): Blocks form submission until it's checked, with the browser's own message.
- `value?` (`string`): What it submits while checked.

### Tabs: `@ui-sdk/react/tabs`

Switch between related panels with one tab selected at a time.

```text
Tabs
├── TabsList
│   ├── TabsTab
│   └── TabsTab
├── TabsPanel
└── TabsPanel
```

`Tabs`:
- `value?` (`T | null`): The selected tab's value.
- `defaultValue?` (`T | null`): The tab selected at first, when uncontrolled.
- `onValueChange?` (`(value, details) => void`): Runs when the selection wants to change.
- `orientation?` (`TabsOrientation`): Which arrow keys move between tabs: left and right, or up and down.
- `activation?` (`"automatic" | "manual"`): `"automatic"` selects a tab as soon as arrow keys focus it.
- `loop?` (`boolean`): Whether arrow keys wrap from the last tab to the first.

`TabsTab`:
- `value` (`string`): Identifies the tab and pairs it with the panel of the same value.
- `disabled?` (`boolean`): Keeps the tab focusable but stops it from being selected, as the tabs pattern asks.

`TabsPanel`:
- `value` (`string`): The value of the tab this panel belongs to.

### Timeline: `@ui-sdk/react/timeline`

Show dated events in order, like an activity feed, a changelog or an order's progress, with arrow keys between them.

```text
Timeline
├── TimelineItem
│   ├── TimelineMarker
│   ├── TimelineConnector
│   ├── TimelineTitle
│   ├── TimelineTime
│   └── TimelineDescription
└── TimelineItem
```

`Timeline`:
- `orientation?` (`TimelineOrientation`): Which arrow keys move between events: up and down, or left and right.
- `loop?` (`boolean`): Whether arrow keys wrap from the last event to the first.
- `feed?` (`boolean`): Whether the events are a feed that loads more as people scroll, rather than a list.
- `busy?` (`boolean`): Whether a feed is loading or changing events, which sets `aria-busy` so screen readers wait until it's done.

`TimelineItem`:
- `value?` (`string`): Names the event for the controller's `focus()`.

### Toggle: `@ui-sdk/react/toggle`

Keep a button pressed, or group toggles with a shared value and arrow-key navigation.

```text
Toggle
└── ToggleIcon
```

`Toggle`:
- `pressed?` (`boolean`): Whether it's pressed.
- `defaultPressed?` (`boolean`): Whether it's pressed at first, when uncontrolled.
- `onPressedChange?` (`(pressed, details) => void`): Runs when a press wants to change it.
- `value?` (`string`): Identifies the toggle inside a group, whose value lists the pressed toggles' values.
- `disabled?` (`boolean`): Stops presses.

`ToggleGroup`:
- `value?` (`T[]`): The pressed toggles' values.
- `defaultValue?` (`T[]`): The toggles pressed at first, when uncontrolled.
- `onValueChange?` (`(value, details) => void`): Runs when a toggle wants to be pressed or unpressed.
- `multiple?` (`boolean`): Whether several toggles can be pressed at once.
- `deselectable?` (`boolean`): Whether the pressed toggle can be unpressed when only one may be pressed.
- `disabled?` (`boolean`): Stops every toggle from being pressed.
- `orientation?` (`ToggleGroupOrientation`): Which arrow keys move between toggles: left and right, or up and down.
- `loop?` (`boolean`): Whether arrow keys wrap from the last toggle to the first.

### Tooltip: `@ui-sdk/react/tooltip`

Name a control or add a short hint on hover and keyboard focus.

```text
Tooltip
├── TooltipTrigger
└── TooltipContent
    ├── TooltipArrow
    └── TooltipShortcut
```

`Tooltip`:
- `open?` (`boolean`): Whether the tooltip is open.
- `defaultOpen?` (`boolean`): Whether the tooltip starts open, when uncontrolled.
- `onOpenChange?` (`(open, details) => void`): Runs when the tooltip wants to open or close.
- `delay?` (`number`): Milliseconds the pointer rests on the trigger before the tooltip opens.
- `closeDelay?` (`number`): Milliseconds before the tooltip closes once the pointer leaves the trigger and the tooltip.
- `disabled?` (`boolean`): Stops the tooltip from opening.
- `toggleable?` (`boolean`): Whether pressing the trigger opens and closes the tooltip, so touch screens can show it too.
- `closeOnPress?` (`boolean`): Whether pressing the trigger closes the tooltip.
- `type?` (`"description" | "label"`): Whether the tooltip names its trigger (`"label"`) or adds a description to it (`"description"`).
- `shortcut?` (`string`): The keyboard shortcut of what the trigger does, like `"mod+s"`, as a hint.

`TooltipContent`:
- `side?` (`Side`): Which side of the anchor the popup opens on.
- `align?` (`Align`): How the popup lines up with the anchor along that side.
- `sideOffset?` (`number`): Gap between the anchor and the popup, in pixels.

`TooltipShortcut`:
- `shortcut?` (`string`): The keys to show.

## More components in an app

A web app can import these too (not in a visual), each from `@ui-sdk/react/<name>`; read its page in `node_modules/@ui-sdk/react/docs/components/` before using it:

- **Forms**: `field` (Field, FieldLabel, FieldDescription, FieldError: connects a control to its label and errors), `label`, `input`, `textarea`, `number-input` (for money, `step={0.01}`), `password-input`, `otp-input`, `file-input`, `date-input`, `date-picker`, `time-input`, `calendar`, `color-picker`, `token-input`.
- **Choosing and searching**: `combobox` (search a list and choose), `autocomplete` (free text with suggestions), `command` (search and run commands), `trigger-menu` (suggestions after @, / or #), `tree`.
- **Overlays and actions**: `dialog`, `alert-dialog` (confirm before an action; `AlertDialogClose value="confirm"` is the agreeing answer), `drawer`, `menu`, `menubar`, `hover-card`, `toast`, `toolbar`.
- **Layout and data**: `navigation-menu`, `pagination`, `resizable`, `image-cropper`, `waterfall`, `preferences`.
- **The agent bridge**: `@ui-sdk/react/agent` (createAgent, registerTools, agentTools).
