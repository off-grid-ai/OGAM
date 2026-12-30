# Opt-in analytics

Off Grid AI Mobile (OGAM) and Off Grid AI Desktop (OGAD) send anonymous stats (counts of what was used and how fast models run) and crash reports to PostHog Cloud EU, only after the user opts in. This file is the single list of what we send. OGAM and OGAD keep an identical copy; change both together.

## Rules

- Off by default. The SDK is not created until the user opts in. Before opt-in the app makes no request to PostHog, with one exception: a content report the person sends with Report (see Report generated content).
- Opt-out shuts the SDK down, drops anything queued and resets the anonymous ID.
- One random anonymous ID per install, made by the SDK. We never call `identify`, never send an email, license key, account ID or device hardware ID.
- PostHog project: EU Cloud, "discard client IP" on, GeoIP off, no autocapture, no session replay, no feature flags, no remote config, no surveys.
- `ui_action` uses fixed ids from source, never visible text; it is not autocapture. OGAD collects the allow-list at build time from the string literals in its own source (every `data-action`, `data-testid` and fixed `aria-label`); main drops any id outside it, so a computed label such as `Delete <name>` can never pass.
- Debug builds (`__DEV__`, unpackaged Electron) never start the SDK.
- Consent is per device. It never syncs between devices.
- Data retention: 12 months.

## Never send

- Prompts (except the reported prompt in `content_reported`, below), replies, transcripts, reasoning, tool arguments or tool results.
- File names, document names, paths, URLs, domains, hostnames or IP addresses (including remote server and LAN addresses), except as typed inside a reported prompt.
- Search terms.
- Names of imported model files, private Hugging Face repos or custom MCP connectors. Send `custom` instead.
- Error messages or stack frames before scrubbing (see Crashes).

## Properties on every event

| Property | Values |
|---|---|
| `platform` | `ios`, `android`, `macos`, `windows`, `linux` |
| `app_version` | e.g. `0.0.115` |
| `channel` | `stable`, `nightly` |
| `pro` | `true`, `false` |
| `device_class` | `phone`, `tablet`, `desktop` |
| `ram_gb` | total RAM, rounded to whole GB |
| `os_version` | e.g. `18.1`, `15` |
| `locale` | language only, e.g. `en` |

## Shared value rules

- `model`: catalog ID, or public Hugging Face `owner/repo`, or `custom`. Plus `quant` (e.g. `Q4_K_M`) and `size_bucket` (`<1GB`, `1-2GB`, `2-4GB`, `4-8GB`, `>8GB`).
- `engine`: `llama.cpp`, `mlx`, `litert`, `executorch`, `coreml`, `onnx`, `whisper`, `sd.cpp`, `remote`.
- `backend`: `cpu`, `gpu`, `npu`, `remote`.
- `error_code`: a fixed code from our own error classes, never a raw message.
  - OGAM: a model that would not load says why (`src/utils/modelLoadCause.ts`): `model_file_damaged`, `model_unsupported`, `not_a_chat_model`, `out_of_memory`, `engine_start_failed`, or `model_load_unexplained`.
  - OGAM: a failed reply says `context_full`, `engine_run_failed`, `engine_busy` or `no_model_loaded` in place of a bare `error`.
  - OGAM: a first model Play stopped delivering says `pack_network`, `pack_storage`, `pack_refused`, `pack_canceled` or `pack_failed` (Android, from Play's own code).
- Durations in milliseconds, rounded. Rates rounded to one decimal.

## Events

### App and screens

| Event | Properties |
|---|---|
| `app_opened` | `cold_start_ms`; OGAD also `resumed` (`true` when focus returns after a session ended; `cold_start_ms` is then null) |
| `app_backgrounded` | `session_ms` (time in the foreground) |
| `$screen` (OGAM, SDK `screen()`) / `screen_viewed` (OGAD) | `screen`, `prev_screen`, `prev_ms` |

`screen` is a route name in lowercase with dashes (`home`, `project-detail`), never its params. A tab inside a screen is `<screen>:<tab>` (`models:image`). A sheet or modal over a screen is `<screen>:<sheet>` (`chat:model-selector`); when it closes, the screen under it is shown again. Each name matches `^[a-z0-9][a-z0-9:_-]{0,47}$`.

OGAD: a view's own page is `<view>:<page>`: a Settings section (`settings:analytics`), a tab (`models:image`, `entities:people`) or a Video Studio page (`video:watch`, `video:making`). A dialog is `dialog:<id>`, a side panel `panel:<id>` and the command palette `command_palette`; `<id>` is the overlay's fixed `data-testid` or `aria-label`, else the name is `dialog` / `panel` alone. `prev_ms` counts only time while the window is visible and focused.

Sessions follow PostHog's own rule: a session ends after 30 minutes away. A shorter trip (switching to another app for a moment) carries on the same session and sends nothing; `session_ms` adds up the time in the foreground across those trips.

- OGAM: a session starts at launch. Going to the background sends nothing. Coming back after 30 minutes or more sends that session's `app_backgrounded` and `session_summary`, dated when it went to the background, then starts a new one. A session the app was killed in, in the background, is sent the same way on the next launch. `app_opened` is still sent each time the app comes back.
- OGAD: a session starts when one of the app's windows takes focus and ends after 30 minutes with no window focused, or at quit.

### Session summary

Taps, long-presses, scrolling, errors shown and settings changed are counted on the device, never sent one by one. One `session_summary` goes when the session ends, with its `app_backgrounded`, or on the next launch with `recovered: true` when the app was killed or crashed in the foreground (the counters are kept on disk while the session runs, and only while Anonymous stats is on).

| Property | Values |
|---|---|
| `session_ms` | time in the foreground |
| `screens` | how many different screens were shown |
| `screen_views` | how many times a screen was shown |
| `actions` | `{ "<screen>:<id>": count }`, the 50 most used. OGAD: `<screen>` is the view (`chats`, `settings`), and `<id>` is the pressed control's `data-action`, else `data-testid`, else its fixed `aria-label`, normalised (`Send message` → `send-message`); a menu item, tab, switch and option count like a button. `<id>` is the control's test id, never its label or any visible text. A test id with a variable part (`kb-document-remove-${id}`) is sent as its fixed part only (`kb-document-remove`), so ids and names never leave the device. Only ids written in the app's source can be sent; anything else counts as `other`. Each id matches `^[a-z0-9][a-z0-9:_-]{0,63}$`. A switch counts like a tap. |
| `long_press` | OGAM: `{ "<screen>:<id>": count }`, the same ids |
| `max_scroll_pct` | `{ "<screen>": 0 \| 25 \| 50 \| 75 \| 100 }`: how far down the screen's main list the person got, rounded down to a quarter. Up to 50 screens. |
| `errors_shown` | `{ "<key>": count }`. OGAD: an error toast's `error_code` (`toast` when the toast has none). OGAM: `<screen>:alert` for an alert that reports a failure (only that yes/no is taken from it, never its words). |
| `settings_changed` | `{ "<setting>": count }`: the setting's name, plus `=<value>` only when the value is a switch or one of a fixed list (`theme=dark`, `flash_attn=true`). A number or text the person typed is never sent. |
| `recovered` | `true` when sent on the launch after the session it counts |
| `shortcuts` | OGAD: `{ "<id>": count }`: `command_palette`, `back`, `forward`, `zoom_in`, `zoom_out`, `zoom_reset`, `clipboard_popup`, `dictation` |
| `commands` | OGAD: command palette choices: `go_to:<screen>`, `open_result`, `see_all` |
| `error_responses` | OGAD: `{ "<error_code>:action" \| "<error_code>:dismiss": count }`: what the person did with an error toast |
| `empty_states` | OGAD: `{ "<screen>": count }`: a screen that showed its empty state |
| `notifications_clicked` | OGAD: `{ "<type>": count }`: `actions`, `day`, `replay`, `meetings`, `chat` |
| `scribe` | `{ "<origin>:<act>": count }`: what Scribe did, never the text, the word, the app or the site. `<origin>`: `app` (this app: notes, chat, any field), OGAD `apps` (other apps: the underlines and the rewrite hotkey), OGAD `extension` (the paired browser extension, which sends nothing itself), OGAD `api` (the writing API), OGAM `share` (opened from another app). `<act>`: `applied` (a fix picked), `dismissed` (an issue ignored), `learned` (a word added), `improve` (a rewrite made). |
| `chat_inputs` | OGAD: `{ "drop:<file_type>" \| "paste:<file_type>": count }`: files dropped or pasted into chat, by type only (`file_type` as in `document_added`) |

Each map is capped: 50 keys sent, 200 held while the session runs.

### Event budget

The PostHog free plan (about 1M events a month) also keeps the 12-month retention promise, so the event count is designed in:

- Per session: `app_opened`, `app_backgrounded`, `session_summary`, plus one `$screen` per screen, tab or sheet shown.
- Per message: `message_sent` and `generation_finished`.
- Once a day: `features_snapshot` and `usage_snapshot`.
- Everything a person does many times a minute (taps, scrolls, errors shown) is inside `session_summary`.

Estimate for an active user: 2 sessions (6), 12 screen views, 5 messages (10), 2 snapshots, 2 other actions: about 30 events a day. The free plan then covers about 33,000 active user-days a month, for example 1,100 people who use the app every day.

### Consent

| Event | Properties |
|---|---|
| `analytics_opted_in` | `source`: `setup`, `settings`, `failure_prompt`, `first_chat_prompt` |

### Models

| Event | Properties |
|---|---|
| `model_download_started` | `model`, `quant`, `engine` (OGAD, chat models), `size_bucket`, `network` (`wifi`, `cellular`, `ethernet`, `unknown`), `free_storage_gb` |
| `model_download_finished` | same + `duration_ms`, `mb_per_sec`; OGAM also `resumed` (the app was closed and opened again while it ran; `mb_per_sec` is then left out) |
| `model_download_failed` | same + `duration_ms`, `error_code`; OGAM also `resumed` |
| `model_download_cancelled` | OGAM: the person cancelled or removed it. The start's properties + `duration_ms`, `resumed` |
| `model_loaded` | `model`, `quant`, `engine`, `backend`, `soc`, `free_ram_gb`, `load_ms`; OGAM also `residents` (our other models in memory at the start, or `none`), and a chat model adds `low_memory` (loaded mapped because a copy would not fit) |
| `model_load_failed` | same + `error_code` |

OGAM keeps the downloads that are still open on the phone, only while Anonymous stats is on, so one that ends while the app is closed is reported on the next launch. An attempt older than 14 days is dropped.

A video model pack reports downloads once for the whole pack: `model` is its catalog ID and `quant` is empty. A video model loads inside each generation: OGAD sends `model_loaded` / `model_load_failed` for each clip's engine start; OGAM sends none.

### Generation

| Event | Properties |
|---|---|
| `generation_finished` | `modality` (`text`, `vision`, `image`, `video`, `stt`, `tts`, `embedding`), `model`, `engine`, `backend`, `outcome` (`done`, `stopped`, `failed`), `ttft_ms`, `tokens_per_sec`, `context_tokens_bucket` (`<2k`, `2-8k`, `8-32k`, `>32k`), `battery_pct` (rounded to 10), `charging`, `error_code`, `source` (`app`, `api`, `extension`; OGAD only), `purpose` (OGAD, text only: `chat`, a reply someone waits for; `task`, a step of a computer or web task; `background`, what the app writes for itself; left out for `api`). Video sends `duration_ms` (the whole generation) instead of `ttft_ms`, `tokens_per_sec` and `context_tokens_bucket`, plus `has_init_image` (a start image or a continued shot), `story` (part of a film) and `quality` (`draft`, `final`) for films. |

| `reply_missed` | OGAM: a message got no reply. `end`: `left` (the app went to the background first) or `blocked` (something had failed, or the message could not be taken). `stage`: `model_downloading`, `model_loading`, `waiting`, `before_first_word`, `writing`. `waited_ms`, `first_ever` (the first message on this install; left out when the message was not taken), `error_code` (`no_model`, `no_vision`, or the code of the download or load that failed). Once per message. Never the message, the chat or its ID. |

### Actions

| Event | Properties |
|---|---|
| `chat_created` | none |
| `message_sent` | `has_image`, `has_document`, `tools_enabled` |
| `first_message` | once per launch, at the first message: `since_launch_ms`, `first_ever` (the first message on this install), `since_install_ms` (only when `first_ever`) |
| `message_action` | `action`: `copy`, `edit` |
| `item_deleted` | `item`: `chat`, `project`, `document` |
| `model_selected` | a model was picked: `modality` (`text`, `image`, `video`; OGAD also `vision`, `tts`, `stt`, `embedding`, `computer_use`), `model`, `source` (`model_picker`, `models_screen`, `setup`, `chat`, `home`, `settings`, `video`, `unknown`; OGAD also `image_settings`, `video_settings`, `meetings`, `voice`, `computer_use`, `artifact`) |
| `video_action` | `action`: `extend`, `make_story`, `save`; OGAD also `new_shot`. OGAD reports saving as `media_exported`. |
| `media_exported` | OGAD: `kind`: `image`, `clip`, `film`, when one is saved to a file the person picks |
| `meeting_stopped` | OGAD: `reason` (`user`, `inactivity`, `max_duration`), `duration_ms`. Never the meeting, its platform or who was in it. |
| `brain_action` | OGAD: `action`: `capture_paused`, `capture_resumed`, `search` (a meaning search on the Search screen, at most once a minute; never the terms), `action_accepted`, `action_dismissed`, `vault_unlocked`, `vault_exported` |
| `reply_regenerated` | none |
| `boost_promo_shown`, `boost_promo_clicked`, `boost_promo_dismissed` | the private cloud promo: seen (once per session per surface), its button, or closed. `surface`: `models`, `model_settings`, `onboarding`, `home` (OGAM) |
| `step_up` | the offer of a smarter model: seen (once per session per moment), or what the person chose. `moment`: `photo`, `asked`, `first_answer`, `coming`, `ready` (OGAM), `model_page`. `action`: `shown`, `get`, `retry`, `switch`, `computer`, `boost`, `close` (OGAM), `open`. `from_level`: the level of the model in use (`quick`, `everyday`, `solid`, `strong`, `smartest`), never its name. |
| `faster_answers` | OGAD: the offer of faster answers from the same model. `action`: `shown`, `accepted`, `not_now`, `finished` (its file is on the computer), `faster` or `not_faster` (timed on the person's own answers; `not_faster` turns it off), `space_freed`. Never the model or the speed. |
| `onboarding_picks` | what the person picked in onboarding, as fixed ids: `groups` and `features` (comma-joined, e.g. `chat,images`). OGAM also `skipped: true` when the picks were skipped. Sent once, with the setup opt-in. Picks changed later in Settings are not sent. |
| `project_created` | none |
| `document_added` | `file_type` (an extension the app opens, else `other`; `none` without one), `size_bucket` |
| `feature_used` | `feature`: `voice_input`, `tts`, `image_generation`, `video_generation`, `vision`, `web_search`, `tools`, `mcp_tool`, `remote_server`, `browser_action`, `clipboard`, `meetings`, `sync`, `capture` (OGAD), `scribe` (a fix, an ignore or a word learned), `improve` (a rewrite made), `notes` (a note saved), `vault` (the vault opened or an item saved), OGAD `vault_share` and `vault_share_saved` (a vault item shared, or one received and saved), `meeting_share` (a meeting link made: `audio`, `video`, `smaller`, `passphrase` as `true`/`false`) and `meeting_import` (a shared meeting saved). OGAM sends `scribe`, `improve`, `notes` and `vault` at most once per session; OGAD sends each feature at most once in 10 minutes. |
| `features_snapshot` | once a day: one `true`/`false` property per feature that is switched on. `video_generation` is true when a local video model is active or a remote video model is picked. `notes`: there is at least one note; `vault`: the vault holds an item (OGAM: sent only while the vault is open). OGAD also `scribe` (Scribe on), `scribe_everywhere` (Scribe in other apps on) and `improve` (a model is set up for rewrites). A flag that is not known (the library not read yet, the vault locked) is left out, not sent as false. OGAD: `image_generation`, `tts`, `voice_input` are true while a model is picked for them; `vision` while the chat model reads images; `capture` while screen capture runs; `meetings` after a meeting recorded in the last 30 days. |
| `usage_snapshot` | once a day, beside `features_snapshot`: how much the person has. Counts: `chats`, `messages`, `user_messages`, `projects`, `knowledge_documents`, `generated_images`, `generated_videos`, `films`, `models_text`, `models_image`, `models_video`, `models_stt`, `models_tts`, `mcp_servers`, `paired_devices`, `remote_servers`, `notes`, `note_folders`, `learned_words` (words taught to Scribe), `vault_items` (only while the vault is open). Each count is rounded down to the nearest of 0, 1, 2, 5, 10, 25, 50, 100, 250, 500, 1000. OGAD also counts `models_vision` and `models_embedding`. Appearance: `theme` (`system`, `light`, `dark`); OGAM `font_scale` (the system text size, one decimal); OGAD `ui_animations` (`true`, `false`) and `zoom_level` (page zoom in half steps, -5 to 5). Never a name or a word. |
| `problem_reported` | none |
| `rating_prompt_shown` | OGAM: the in-chat rating ask showed. `trigger` (`text`, `image`: the 2nd successful reply or image this session) |
| `rating_prompt_rate_tapped` | OGAM: `trigger`, `route` (`native`: the store's own review dialog; `store_link`: the store page, when the dialog cannot show) |
| `rating_prompt_dismissed` | OGAM: `trigger`, `choice` (`not_now`: Not now, swipe or tap outside; `never`: Don't ask again) |
| `github_star_tapped` | OGAM: `source` (`settings`) |

### Flows (funnels)

All multi-step journeys use three events with a `flow` property, so every funnel is built the same way in PostHog.

| Event | Properties |
|---|---|
| `flow_started` | `flow` |
| `flow_step` | `flow`, `step` |
| `flow_finished` | `flow`, `outcome` (`done`, `failed`, `cancelled`), `duration_ms`, `failed_step`, `error_code` |

| `flow` | Steps |
|---|---|
| `onboarding` | OGAM: `groups_shown`, `features_shown`, `guide_shown`, then both: `setup_shown`, `download_started`, `download_done`, `model_loaded`, `first_message`, `first_reply`. It is done at `first_reply`. Setup is shown before the person can opt in, so `flow_started` and the steps so far are sent when they opt in on that screen. |
| `model_transfer` | `opened`, `device_picked`, `model_picked`, `started` |
| `sync_pairing` | `opened`, `code_shown`, `code_entered`, `paired` |
| `remote_server` | `opened`, `address_entered`, `tested`, `connected` |
| `voice_setup` | `opened`, `model_picked`, `downloaded` |
| `image_setup` | `opened`, `model_picked`, `downloaded` |
| `video_setup` | `opened`, `model_picked`, `downloaded` |
| `video_story` | `storyboard_shown`, `draft_started`, `draft_finished`, `final_started` (`detail`: `now`, `tonight`), `final_finished`, `exported`. A film made on another device reports on the device that rendered it. Never the sentence, shot text or narration. |
| `meeting_import` | OGAD: `opened`, `passphrase_asked`, `saved`. Never the link, the passphrase or the meeting. |
| `connector_add` | `opened`, `connector_picked` (`catalog_id` or `custom`), `authorised` |
| `pro_upgrade` | `gate_shown` (`feature`), `paywall_viewed`, `purchased` |

### Crashes

| Event | Properties |
|---|---|
| `$exception` | SDK exception capture. Scrub message and frames before send: replace paths with the file name only, drop any quoted text, keep type, file name, line, function. A file name is kept only for the app's own code (e.g. `index.js`); a person's file, the home folder and the account name become `<file>` / `<user>`. |
| `unclean_exit` | Sent on the next launch when the app died in the foreground during a model load or a generation. `stage` (`load`, `generate`; `generate` includes a video generation), `model`, `engine`, `backend`, `free_ram_gb`, `residents` (OGAM), `elapsed_ms`. Not sent after a background kill, an app update or a reboot. |
| `llama_server_crashed` (OGAD) | `model`, `engine`, `backend`, `exit_code`, `classified` |

## Report a problem

- OGAM: shows the debug log, then opens the share sheet addressed to support. iOS attaches the log file; Android puts the log's latest part in the message text.
- OGAD: shows the debug log with Copy, then opens a mail draft to the support address; the user pastes the log into it (a `mailto:` link cannot attach a file).
- The debug log never holds chat content: no log line may include prompts, replies, transcripts or tool output.
- The user sees the log before it is sent.
- It works whether or not analytics is on.

## Report generated content

- OGAM: Report on a generated image or video (chat, Gallery, Video Studio) sends one event, `content_reported`: `type` (`image`, `video`), `reason` (`sexual`, `violent`, `hateful`, `harmful`, `other`), `prompt`, `model`, `platform`, `app_version`.
- `prompt` is the prompt exactly as the person typed it, so a reviewer sees what made the image or video; any URL or path typed in it goes too. Nothing else from the chat is sent.
- It is sent because the person pressed Report, so it goes whether or not analytics is on. It does not start analytics: no SDK, a fresh ID for each report, no person profile.
- The picture or clip is never sent.
- The report sheet says what is sent, above its Send button.
