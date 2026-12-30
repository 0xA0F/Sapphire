---
trigger: glob
description: Google Material Design 3 (M3) design system and mobile-first adaptive layout rules for web UI
globs: "**/*.{html,css,scss,jsx,tsx,vue,svelte}"
---

# UI Design System: Google Material Design 3 (Mobile-First Web)

All UI development, styling, and layout refactoring must strictly follow Material Design 3 (M3) principles, prioritizing mobile web ergonomics while adapting cleanly to desktop screens.

## 1. Adaptive Layout & Window Size Classes (M3 Standard)
Design mobile-first, then scale up across M3 breakpoints:
- **Compact (`< 600px`, Mobile)**: Single-column flow, `16px` horizontal page margins, `12px–16px` vertical gaps between cards/blocks. Never allow horizontal overflow on `375px` viewports.
- **Medium (`600px – 839px`, Tablet / Large Phone)**: `24px` page margins, 2-column grid where appropriate.
- **Expanded (`>= 840px`, Desktop)**: `24px+` margins, constrain main reading/interaction content to `max-width: 1080px–1200px` centered (or use two-pane list-detail layout).
- **Navigation Adaptation**:
  - Mobile (`< 600px`): Fixed **Bottom Navigation Bar** (3–5 destinations max, height `64px–80px`, with pill-shaped active indicator and `padding-bottom: env(safe-area-inset-bottom)` for iOS/mobile browsers).
  - Desktop (`>= 840px`): Switch automatically to a left **Navigation Rail** (`80px` width) or clean **Top App Bar**. Do not stretch a mobile bottom bar across a desktop screen.

## 2. Spacing Scale & Touch Ergonomics
- **Grid Rhythm**: Strictly use a `4px` micro-unit and `8px` base scale (`4, 8, 12, 16, 20, 24, 32, 48px`). No arbitrary odd pixel values.
- **Touch Targets (Critical for Mobile Web)**: Every interactive element (buttons, icon buttons, tabs, list rows, checkboxes) MUST have a clickable/tappable area of at least **`48px × 48px`** (even if the visual icon is `20px–24px`), with at least **`8px`** spacing between adjacent targets to prevent mis-taps.
- **Card & List Padding**: Card internal padding `16px` (compact) to `20px` (spacious). Icon-to-text gap strictly `8px` or `12px`.

## 3. M3 Tonal Surface & Color Roles
Prefer **tonal elevation (subtle background shades)** over heavy drop shadows to separate UI hierarchy. Use CSS variables / semantic tokens mapped to the project's existing theme—never hardcode random hex colors in components:
- `surface` / `surface-container-lowest`: Page base background.
- `surface-container-low` / `surface-container`: Cards, list blocks, panels.
- `surface-container-high` / `surface-container-highest`: Input fields, modals, bottom sheets, active containers.
- `primary` / `on-primary`: Primary CTA buttons, active states (use sparingly, 1 primary action per screen).
- `primary-container` / `on-primary-container`: Secondary emphasis, active nav pill indicator, selected chips.
- `on-surface` / `on-surface-variant`: Primary text vs. secondary metadata/captions.
- `outline-variant`: Subtle `1px` dividers or outlined card borders (low contrast, non-intrusive).
- **Contrast**: Maintain WCAG AA minimum (`4.5:1` for normal text, `3:1` for large text and UI controls).

## 4. Shape System (Corner Radius)
Keep corner radii consistent across the entire app:
- `8px` (Small): Chips, tooltips, small inputs, badges.
- `12px` (Medium): Standard cards, contained list groups.
- `16px` (Large): Prominent cards, floating action buttons (FAB).
- `28px` (Extra-Large): Modals, dialogs, mobile bottom sheets (top corners `28px`).
- `9999px` (Full / Pill): Primary/secondary buttons, segmented controls, active nav indicators, search bars.

## 5. Typography & Mobile Readability
Establish clear hierarchy without relying on loud colors:
- **Page Title (`Headline`)**: `22px–24px`, font-weight `600`, line-height `1.3`.
- **Section / Card Title (`Title`)**: `16px–18px`, font-weight `600`, line-height `1.4`.
- **Body Text**: `15px–16px`, font-weight `400`, line-height `1.6` (comfortable for mobile reading).
- **Metadata / Labels**: `12px–13px`, font-weight `500`, `on-surface-variant` color.
- **Input Font Size Rule**: All `<input>`, `<textarea>`, and `<select>` elements MUST use **`font-size >= 16px`** on mobile to prevent iOS Safari automatic page zoom on focus.

## 6. Interaction States & Feedback
Every interactive control must implement clear M3 state feedback:
- **Hover (Desktop only, wrap in `@media (hover: hover)`)**: Subtle `8%` overlay tint so hover states do not stick after tapping on mobile.
- **Active / Pressed**: `12%` overlay tint or subtle scale feedback (`scale(0.98)`), fast transition (`150ms–200ms cubic-bezier(0.2, 0, 0, 1)`).
- **Focus**: Visible focus ring for keyboard accessibility on desktop.
- **Disabled**: `38%` opacity content, `12%` container tint, `pointer-events: none`.
- **Async & Empty States**: Always provide skeleton loaders (not blank flashes), clean empty states with a clear next action, and mobile-friendly bottom sheets instead of cramped center popups when displaying mobile menus/options.

## 7. Strictly Prohibited (Anti-Patterns)
- **NO** generic "AI aesthetic" neon/purple gradients, glassmorphism clutter, or heavy diffuse drop shadows (`box-shadow` blur `> 16px` on regular cards).
- **NO** nested cards inside cards (use subtle dividers, spacing, or tonal shifts instead).
- **NO** desktop-first dense tables crammed into mobile screens (convert to stacked cards or clean list items on `< 600px`).
- **NO** sticky hover effects on touch devices or fixed elements overlapping mobile bottom safe areas.
- **NO** cluttering a single screen with multiple competing bright primary buttons.
