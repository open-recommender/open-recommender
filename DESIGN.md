---
version: alpha
name: OpenRecommender
colors:
  background: '#F6F8FA'
  foreground: '#10131A'
  primary: '#BAFA63'
typography:
  body:
    fontFamily: system-ui
    fontSize: 1rem
    fontWeight: 400
    lineHeight: 1.5
rounded:
  md: 0.5rem
spacing:
  sm: 0.5rem
  lg: 1.5rem
components:
  page:
    backgroundColor: '{colors.background}'
    textColor: '{colors.foreground}'
    typography: '{typography.body}'
    padding: '{spacing.lg}'
  page-dark:
    backgroundColor: '{colors.foreground}'
    textColor: '{colors.background}'
  button-primary:
    backgroundColor: '{colors.primary}'
    textColor: '{colors.foreground}'
    rounded: '{rounded.md}'
    padding: '{spacing.sm}'
---

## Overview

Give each view one clear task. Start with the data or the next step.

## Colors

Reserve logo lime for the primary action. Keep its label dark in both themes.
Use a dark edge on light backgrounds. Pair every status with text.

## Typography

Use the system font. Align numeric columns to the right with tabular figures.

## Layout

Separate sections with space or dividers. Avoid nested cards.
On narrow screens, stack controls and keep scrolling local to wide tables.

## Components

Use shadcn/ui variants and semantic theme variables. Add only the components in use.
Keep keyboard focus visible. Give every field a label and every icon button an accessible name.
