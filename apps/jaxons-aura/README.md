# Jaxon's Aura

Jaxon's Aura is an independent, Speak-derived communication workspace designed to make wording easier to explore for people with different communication preferences, including neurodivergent and autistic users. Users choose a literal, concise, or detailed explanation; no diagnosis or assigned neurotype is required.

## Current implementation and provenance

This is a **new local implementation created November 30, 2026, based on the recovered boundary documents**. It is not recovered historical Jaxon's Aura source. The earlier repository separation pass located a product README and architecture boundaries, but no historical application implementation under the Jaxon names.

The original Azure-assisted product description remains a possible future integration boundary, not a present capability. This implementation has no Azure adapter, service credentials, generative model, microphone, audio processing, Bluetooth access, or connection to another app's session. It has no package dependencies, analytics, external fonts, or third-party assets.

## What it does

- Keeps the exact user-entered text, including spacing and Unicode, visible beside any guidance.
- Runs a small, deterministic English wording/context guide only after **Explore wording** or Ctrl/Cmd+Enter.
- Gives a literal explanation where a narrow supported pattern makes that defensible, several tentative readings without rankings, the limits of the guide, and a gentle question the user may choose to ask.
- Supports short expressions such as “Fine.”, “Great!”, “Maybe later.”, a limited set of indirect requests, conversation requests, reassurance, and one familiar idiom. Negated or longer unrelated sentences fall back to an explicitly limited general guide.
- Labels optional cues as **reported by you**. Cues do not select, rank, or establish an interpretation. Text does not supply audible tone.
- Offers **Original only**, which displays the exact wording without running the interpretation function.
- Offers an always-available **Clear everything** control. Changing wording, preferences, or cues clears the previous explanation; new guidance requires another explicit action.
- Rejects empty input and input over 2,000 Unicode code points without shortening the user's original. This is a bounded message workspace, not a document or transcript processor.
- Exports an optional unsigned metadata JSON record containing only app/version, local processing/method, selected profile, status, and character count. There is deliberately no content-export option. Original wording, suggestions, contextual cues, and arbitrary added properties are excluded.

## Limits and privacy

The guide cannot know a speaker's emotion or intent, detect sarcasm, infer a medical condition, or reliably interpret unfamiliar wording, languages, dialects, cultural conventions, or a missing conversation. It does not assign probabilities or a “correct” reading. A clarification question can be more useful than any tentative reading.

Content is processed in the current page. The app does not send it to a service, store it in browser storage, or read sibling app data. Clearing removes app-held input and output; navigation clears app-held content before a history snapshot. User-chosen clipboard copies and metadata downloads remain under the browser/user's control.

The page sets a restrictive content security policy that blocks network connections from app code. All user wording is rendered with text nodes; instructions and HTML supplied as wording remain data. No input is evaluated as code or routed to a generative service.

This release is a wording and conversation aid, not a clinical assessment or an emotion detector. The presence of a context checkbox never makes a psychological inference more certain.

## Run and verify

From the repository root:

```sh
node scripts/speak-research-server.mjs
node --test apps/jaxons-aura/*.test.mjs
```

Open the preview server's `/jaxons-aura/` route. All app assets use relative URLs; the **Speak workspaces** link returns to the suite root. The page uses responsive desktop/mobile layouts, native keyboard controls, visible focus, explicit labels, live status announcements, reduced-motion support, and a direct original-only mode.

The behavioral tests were written and run before the production module: the first run failed because `interpretation.mjs` did not exist. Tests then verify exact preservation, ambiguous wording, missing and oversized input, Unicode, negation fallbacks, unsupported cue handling, preferences, instruction-like input as data, absence of certain/diagnostic output, and metadata content exclusion.

## App-local interfaces

`interpretation.mjs` exports:

- `interpretText({ text, profile = 'literal', cues = [] })` → preserved original, status, profile, local method/version, pattern/basis, literal explanation, tentative possibilities, clarification, uncertainty, limits, and attributed cues.
- `exportMetadata(result)` → allowlisted metadata with no wording, suggestions, or cue values.
- `MAX_INPUT_LENGTH`, `PROFILES`, `CUE_OPTIONS`, and `VERSION`.

`app.mjs` owns only this page's ephemeral state. Main integration IDs are `wording`, `profile`, `cue-options`, `interpret-button`, `direct-button`, `clear-button`, `result`, `original`, `possibilities`, `clarification`, `copy-button`, and `export-button`.

See `docs/superpowers/specs/2026-11-30-speak-bluetooth-controls-design.md` for the authorized implementation decision and `docs/architecture/SPEAK-WHISPER-JAXONS-AURA-SEPARATION.md` for the independent-application boundary.
