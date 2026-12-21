# Third-party notices

Beesk is MIT-licensed (see [LICENSE](LICENSE)). It contains or adapts the work below. Each section says what was taken and under which terms.

Contents: bb-sidebar, Task colours, Telegram notifications, bb-plugin-t3sidebar, T3 Code, bb-plugin-worktree-ports, Voice icons, Bundled npm packages, Beesk icon.

## bb-sidebar

Beesk is a derivative of [bb-sidebar](https://github.com/yusuf8834/bb-sidebar) by Yusuf Akbulut, released under the MIT License (base commit b5cb2e3, version 0.3.18). The thread list, its lifecycle server and its settings page are that project's work, changed and extended here.

Copyright (c) 2026 Yusuf Akbulut

The original copyright notice and license terms remain in [LICENSE](LICENSE).

## Task colours

`src/tasks` is ported from the task-colors plugin of its author (palette, assignment rules, ```` ```task ```` renderer, header strip). That plugin's scaffold vendored shadcn/ui components (MIT, copyright shadcn); the port needs none of them and copies none. If a shadcn component is vendored later, record it here.

## Telegram notifications

`src/notify/telegram-*.ts` is written for Beesk from the public [Telegram Bot API documentation](https://core.telegram.org/bots/api) (`getMe`, `getUpdates`, `sendMessage`). No code was copied from the third-party `inbox` plugin (notpritam/bb-plugin-inbox, MIT), which implements a similar channel, so none of its notices apply.

## bb-plugin-t3sidebar

Beesk includes code adapted from [bb-plugin-t3sidebar](https://github.com/SawyerHood/bb-plugin-t3sidebar), created by Sawyer Hood and released under the MIT License.

Copyright (c) 2026 Michael Yong

The original copyright notice and license terms remain in [LICENSE](LICENSE).

## T3 Code

[T3 Code](https://github.com/pingdotgg/t3code) by T3 Tools Inc. was used as the design and interaction reference for this sidebar. T3 Code is released under the MIT License.

Copyright (c) 2026 T3 Tools Inc.

## bb-plugin-worktree-ports

Port parsing and workspace attribution are adapted from bb-plugin-worktree-ports.

MIT License

Copyright (c) 2026 xlightxyearx

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.

## Voice icons

The microphone, waveform and stop glyphs in `src/voice/icons.tsx` are original to Beesk (MIT, same as the repository). They were compared with the Lucide and Hugeicons sets only to avoid copying; none of their path data is used. No code, icon or text from the `bb-handsfree` plugin or from its patch is included.

## Bundled npm packages

The built plugin (`dist/`) bundles these npm packages (checked against `dist/*.js.map` and the app bundle). Each is MIT- or ISC-licensed; their copyright notices are kept in the packages themselves and are reproduced here by name and holder.

| Package | Bundle | Licence | Copyright holder |
|---|---|---|---|
| zod | host, server | MIT | Colin McDonnell |
| cron-parser | server | MIT | Harri Siirak |
| luxon (via cron-parser) | server | MIT | JS Foundation and other contributors (Isaac Cambron) |
| @get-bb/plugin-sdk (host entry) | host | MIT | bb authors |
| cross-spawn | host | MIT | André Cruz |
| which | host | ISC | Isaac Z. Schlueter and contributors |
| isexe | host | ISC | Isaac Z. Schlueter and contributors |
| path-key | host | MIT | Sindre Sorhus |
| shebang-command | host | MIT | Kevin Mårtensson |
| shebang-regex | host | MIT | Sindre Sorhus |
| react-day-picker | app | MIT | Giampaolo Bellavite |
| date-fns (via react-day-picker) | app | MIT | Sasha Koss and Lesha Koss |
| @hugeicons/core-free-icons, @hugeicons/react | app | MIT (package metadata) | Hugeicons |

React, Radix UI, sonner, clsx and tailwind-merge are provided by bb at runtime and are not bundled. Build, test and lint tools (vitest, biome, knip, TypeScript) are development-only. If a release bundle adds a package, add it to this table. The bundled `@hugeicons/core-free-icons` 4.3.0 and `@hugeicons/react` 1.1.10 both declare the MIT licence in their package.json; the free icons are used under that licence, with attribution kept here.

## Beesk icon

`icons/beesk.svg` and the matching inline glyph in `src/dispatcher/DispatcherTab.tsx` are original to Beesk (a hive cell with bee stripes), released under the same MIT licence as the repository. They were drawn from scratch and not traced from any icon set.
