# torring — памятка по проекту

Что это: десктопный торрент-клиент на Electron 45 + WebTorrent 3.
Качает по magnet и `.torrent`, раздаёт, стримит видео/аудио в встроенный
плеер. Приложение называется **torring** (раньше — `torr`).

Документ для возврата к работе: архитектура, данные, сборка, проверки,
грабли и открытые задачи. Пользовательское описание — `README.md`, список
недоработок — `improvements.md`.

Обновлено: 03.12.2026.

---

## 1. Состояние репозитория

- Путь: `C:\_proj\torr`, ветка `main`, версия `0.1.0`.
- В git один коммит `680a92f Add torr Electron torrent client`.
- **Вся текущая работа не закоммичена.** В рабочем дереве смешаны:
  - пользовательские правки: интерфейс (`src/renderer/*`), `start.cmd`,
    `src/main/settings.js`, `selection.js`, `paths.js`, `test/`,
    `eslint.config.js`, `tsconfig.json`, `src/types/`;
  - доработки этой сессии: portable-режим (`user-data.js`, часть `main.js`),
    сборка (`electron-builder.yml`), иконка (`build/`, `scripts/`), тесты,
    README, improvements.
- Чужие правки не переписывать и не удалять без подтверждения.
- Не закоммичены также удаления `tmp-*.mjs` — это чужие изменения.

Требования: Node.js 22+, npm 12 (install-скрипты разрешены через
`allowScripts` в `package.json` для `node-datachannel`, `bufferutil`,
`utf-8-validate`, `utp-native`).

---

## 2. Архитектура

```
Electron main (Node)                    Renderer (sandbox, без Node)
┌──────────────────────────┐  IPC       ┌───────────────────────────┐
│ main.js                  │◄──────────►│ app.js                    │
│  окно, IPC, настройки,   │  invoke    │  состояние, рендер, плеер │
│  восстановление          │  events    │  drag & drop, диалоги     │
│ torrent-manager.js       │            └───────────────────────────┘
│  WebTorrent, HTTP-сервер │                      ▲
│  выбор файлов, кэш       │                      │ preload.cjs
│ settings.js / paths.js   │            window.torring (contextBridge)
│ selection.js / user-data │
└──────────────────────────┘
```

Изоляция: `contextIsolation: true`, `nodeIntegration: false`,
`sandbox: true`, CSP в `index.html` (`default-src 'self'`,
`media-src ... http://127.0.0.1:*`, `connect-src` туда же). Навигация внутри
окна запрещена, внешние `http(s)`-ссылки уходят в системный браузер.

### Файлы

| Файл | Строк | Роль |
|---|---:|---|
| `src/main/main.js` | ~400 | окно, portable-пути, IPC, настройки, восстановление, выход |
| `src/main/torrent-manager.js` | ~490 | WebTorrent, стриминг, кэш `.torrent`, перенос, снапшоты |
| `src/main/settings.js` | ~94 | settings v2, нормализация, атомарная запись, `.bak` |
| `src/main/paths.js` | ~74 | корень раздачи, каталоги файлов, удаление пустых |
| `src/main/selection.js` | ~28 | выбор файлов с учётом общих кусков |
| `src/main/user-data.js` | ~117 | portable: проверка записи, миграция, резолв кэша |
| `src/preload/preload.cjs` | 22 | `window.torring` |
| `src/renderer/index.html` | 71 | разметка, CSP |
| `src/renderer/app.js` | ~754 | интерфейс, рендер, плеер, DnD |
| `src/renderer/styles.css` | ~570 | тёмная тема |
| `scripts/icon-lib.cjs` | — | PNG decode/encode, resize, ICO (BMP-кадры) |
| `scripts/build-icon.cjs` | — | сборка `build/icon.*` из `build/torrent*.png` |
| `electron-builder.yml` | — | сборка `dir` + `portable` |

---

## 3. IPC и preload

Каналы (`ipcMain.handle`), все возвращают `{ ok, ... }` либо данные:

| Канал | Аргумент | Результат |
|---|---|---|
| `app:state` | — | `{ downloadPath, port, version }` |
| `torrents:snapshot` | — | снапшот (см. ниже) |
| `torrents:add` | `{ magnet, filePath, paused }` | `{ ok, infoHash }` |
| `torrents:remove` | `{ infoHash, deleteFiles }` | `{ ok }` |
| `torrents:pause` | `{ infoHash, paused }` | `{ ok }` |
| `torrents:select-file` | `{ infoHash, index, selected }` | `{ ok }` |
| `torrents:select-all` | `{ infoHash, selected }` | `{ ok }` |
| `torrents:open-folder` | `{ infoHash }` | `{ ok, error? }` |
| `dialog:pick-torrent` | — | `{ ok, filePaths }` |
| `dialog:pick-download-dir` | — | `{ ok, downloadPath, move }` |
| `app:open-external` | `{ url }` | `{ ok }`, только `http(s)` |

События main → renderer:

- `torrents:update` — полный снапшот; отправляется на каждое `changed`
  от менеджера и раз в секунду (`setInterval(pushUpdate, 1000)`).
- `app:toast` — `{ message, kind }` (ошибки торрента, фатальные ошибки).

`window.torring`: `getState`, `snapshot`, `add`, `remove`, `setPaused`,
`setFileSelected`, `setAllFilesSelected`, `openFolder`, `pickTorrentFile`,
`pickDownloadDir`, `openExternal`, `pathForFile`, `onUpdate`, `onToast`.

`pathForFile` использует `webUtils.getPathForFile` — единственный способ
получить путь из drag & drop при `sandbox: true`.

### Снапшот

```
{ port, downloadPath,
  stats: { downloadSpeed, uploadSpeed, progress, ratio },
  torrents: [{
    infoHash, name, magnetURI, ready, progress, downloaded, uploaded,
    downloadSpeed, uploadSpeed, numPeers, length, ratio, done, paused,
    timeRemaining, path, announce, created, comment,
    files: [{ index, name, path, displayPath, length, downloaded,
              progress, selected, media, image, streamUrl }]
  }] }
```

`streamUrl` = `http://127.0.0.1:<port>${file.streamURL}`; сервер создаётся
через `client.createServer({ hostname: '127.0.0.1' })` на случайном порту.

---

## 4. Ключевые сценарии

### Добавление торрента

1. `main`: `manager.add(payload)`.
2. `.torrent` читается в Buffer, magnet — строка; пустая ссылка → ошибка.
3. Проверка дубликата: `client.get(torrentId)`.
4. `client.add(torrentId, { path, paused })`, затем **ожидание `infoHash`**
   (до 15 с): у WebTorrent разбор асинхронный, без ожидания `add()` вернёт
   undefined и UI не выделит новый торрент.
5. Для `.torrent` сразу кэшируются метаданные: `cacheMetadata(infoHash, buffer)`.
6. На `ready` применяется сохранённый выбор (`_restoreSelection`) либо
   выбираются все файлы.
7. `changed` → push в UI + отложенное сохранение настроек.

Дубликаты WebTorrent (`duplicate torrent`) превращаются в понятное
«Этот торрент уже добавлен».

### Восстановление после перезапуска

`restoreTorrents()` идёт по `settings.torrents`:

1. Сначала пробует локальный кэш `resolveMetadataFile(METADATA_DIR, torrentFile)`;
2. если файла нет — magnet/torrentId;
3. при ошибке обоих — предупреждение в консоль, запись остаётся в настройках.

`restored = true` только после прохода: до этого `persistSoon()` не пишет
настройки, чтобы не затереть список неполными данными.

### Выбор файлов

Куски на границах файлов общие, поэтому нельзя просто вызвать
`file.deselect()` у соседа — отрежутся нужные куски. `applySelection()` в
`selection.js` снимает выбор со всех файлов и заново выбирает нужные.
Сохранённый список индексов валидируется (`selectionFromList`).

### Удаление

`remove(infoHash, deleteFiles)`:

1. запоминает каталоги файлов (`fileDirs`) **до** `destroy`;
2. `torrent.destroy({ destroyStore })` с ожиданием callback;
3. при `deleteFiles` — `removeEmptyDirs(base, dirs)` (только внутри `base`,
   непустые пропускаются);
4. удаляет запись из `selections` и кэш метаданных.

### Смена папки загрузок

`dialog:pick-download-dir`:

- та же папка (с учётом регистра на Windows) → просто подтверждение;
- если торренты есть — диалог: «Только новые» / «Перенести файлы» / «Отмена»;
- перенос → `manager.relocateTorrents(target)`.

`relocateTorrents`:

- по одному торренту: кэш метаданных → сохранить выбор/паузу/`addedAt` →
  `destroy` → `movePath` → повторный `add` с новым `path`;
- `movePath`: `rename`, при `EXDEV` — `cpSync` + проверка свободного места
  (`statfsSync`) + `rmSync`;
- откат: при ошибке добавления файлы возвращаются и торрент добавляется по
  старому пути;
- пропуски: нет метаданных, файлов на диске, в новой папке уже есть такое имя,
  путь с несколькими сегментами;
- `migrating` блокирует сохранение настроек, `migratePromise` ждётся при
  выходе.

### Плеер

`openPlayer` выбирает видео/аудио/картинку по расширению и ставит
`src = file.streamUrl`. Ошибки `video`/`audio`/`image` показываются в
`#player-error` с расшифровкой `MediaError.code` (1–4). При закрытии
`src` снимается, `load()` вызывается, ошибки после закрытия игнорируются.
Escape и клик вне окна закрывают плеер.

### Выход

`before-quit`: `quitting = true`, `preventDefault`, остановка таймеров,
ожидание `manager.migratePromise`, сохранение `manager.persisted()`,
`manager.destroy()`, затем `app.exit(0)`. Страховка — 30 с.

`window-all-closed` → `app.quit()`. Второй экземпляр не запускается
(`requestSingleInstanceLock`), существующее окно фокусируется.

---

## 5. Данные на диске

### Portable-режим

```
<папка приложения>\data\
  settings.json          настройки v2
  settings.json.bak
  torrents\<infoHash>.torrent
  profile\               Chromium (Cache, GPUCache, Network, Crashpad, ...)
  logs\
```

- В dev `<папка приложения>` = `C:\_proj\torr`; в сборке — каталог exe,
  у portable — `PORTABLE_EXECUTABLE_DIR` (лаунчер распаковывается в `%TEMP%`).
- `app.setName('torring')` **до** `getPath('userData')`.
- `ensureWritableDir(data)` создаёт каталог и пишет пробный файл; при неудаче
  приложение работает как обычно: `%APPDATA%\torring`, без `setPath`.
- При portable: `app.setPath('userData', data\profile)`,
  `app.setAppLogsPath(data\logs)`.
- `sessionData`, `logs`, `crashDumps` наследуются от `userData`.
- Миграция один раз: если `data\settings.json` ещё нет, копируются настройки
  и `*.torrent` из `%APPDATA%\torring`, затем из `%APPDATA%\torr`.
  Старые папки не удаляются. Битый `settings.json` копируется как есть
  (спасает `.bak`). `torrentFile` при копировании становится именем файла.

### settings.json (v2)

```json
{
  "version": 2,
  "downloadPath": "C:\\Users\\_\\Downloads\\torring",
  "torrents": [{
    "torrentId": "magnet:?xt=...",
    "magnetURI": "magnet:?xt=...",
    "infoHash": "…",
    "name": "…",
    "path": "C:\\…\\Downloads\\torring",
    "torrentFile": "<infoHash>.torrent",
    "paused": false,
    "selected": [0, 2],
    "addedAt": 1760000000000
  }]
}
```

- `normalizeSettings` терпит v1 (`{ torrentId, paused }`), чистит мусор,
  `selected` — только целые ≥ 0.
- Запись: `settings.json.tmp` → `fsync` → rename, старая версия → `.bak`.
- Чтение: сначала основной файл, при ошибке `.bak`; иначе дефолт.
- `selected: null` означает «выбраны все».
- `persistSoon()` — debounce 400 мс, не пишет во время `migrating` и до
  окончания восстановления.

### Загрузки

- По умолчанию `%USERPROFILE%\Downloads\torring` (у существующих пользователей
  остаётся сохранённый путь, часто `Downloads\torr`).
- У каждого торрента свой `torrent.path`; глобальная смена папки не двигает
  старые, пока пользователь не выберет «Перенести файлы».
- На диске вне проекта остаются только метки ОС (Recent, реестр) и `%TEMP%` —
  полностью убрать нельзя.

---

## 6. Сборка

```powershell
npm run pack   # dist\win-unpacked\torring.exe
npm run dist   # + dist\torring-0.1.0-portable.exe
```

`electron-builder.yml`:

- `appId: io.torring.app`, `productName: torring`, `directories.output: dist`,
  `buildResources: build`;
- `files`: `package.json`, `src/**/*` (без `src/types`), без `*.map`;
- `asar: true`; `asarUnpack`: `**/*.node`, `node_modules/node-datachannel/**`,
  `node_modules/utp-native/**`;
- `npmRebuild: false`, `buildDependenciesFromSource: false` — нативные модули
  приходят prebuilds (N-API), Python/VS Build Tools не нужны;
- targets `dir` и `portable` (x64); `win.icon: icon.ico` (путь относительно
  `buildResources`, то есть `build/icon.ico`);
- portable: `artifactName: ${productName}-${version}-portable.${ext}`.

Проверка сборки: запуск exe, окно живо, рядом появляется `data\`
(у portable — `dist\data`).

---

## 7. Иконка

- Исходники: `build/torrent*.png` — 16, 24, 32, 64, 128, 256, 512.
- `npm run icon` → `build/icon.ico` (7 BMP-кадров 16–256; 48 уменьшается из
  64) и `build/icon.png` (512, иконка окна в dev).
- В исходниках была впечатана шахматка прозрачности `#dedede` — при сборке
  нейтральные пиксели 205–238 заменяются белым (цветные не трогаются).
- В ICO используются **BMP/DIB-кадры** (BGRA + AND-маска), не PNG-сжатые:
  Windows не показывала PNG-вариант в exe.
- `win.icon` в конфиге — `icon.ico` (резолвится от `buildResources`).
- Windows кэширует иконки: проверять на свежей копии exe с другим именем.
- В исходнике есть вертикальный шов (левая половина темнее); это не артефакт
  сборки. При желании выровнять — править `build/torrent*.png`.

---

## 8. Команды

```powershell
npm install
npm start            # запуск из исходников
npm run dev          # + DevTools и логи рендерера
npm test             # node:test, 25 тестов
npm run lint         # ESLint 10 (flat config)
npm run typecheck    # tsc --noEmit (checkJs для main/)
npm run icon         # иконки
npm run pack         # папка
npm run dist         # папка + portable
```

F12 — DevTools, F5 / Ctrl+R — перезагрузка окна.

---

## 9. Проверки

### Обязательный минимум после изменений

```powershell
npm test; npm run lint; npm run typecheck
```

Ожидание: 25/25, 0 ошибок, 0 ошибок типов.

### Смоук Electron

```powershell
# dev (8 с)
$p = Start-Process 'node_modules\electron\dist\electron.exe' -ArgumentList '.','--dev' -PassThru
Start-Sleep 8
$alive = -not $p.HasExited
if ($alive) { taskkill /PID $p.Id /T /F }
"dev alive=$alive"

# собранный exe (9 с)
$p = Start-Process 'dist\win-unpacked\torring.exe' -PassThru
Start-Sleep 9
$alive = -not $p.HasExited
if ($alive) { taskkill /PID $p.Id /T /F }
"unpacked alive=$alive data=$(Test-Path 'dist\win-unpacked\data')"

# portable (18 с: лаунчер распаковывается)
$p = Start-Process 'dist\torring-0.1.0-portable.exe' -PassThru
Start-Sleep 18
$alive = -not $p.HasExited
if ($alive) { taskkill /PID $p.Id /T /F }
"portable alive=$alive data=$(Test-Path 'dist\data')"
```

После смоука удалять `dist\data` и `dist\win-unpacked\data`, чтобы профиль и
настройки не попадали в артефакты.

### Проверка иконки в exe

Windows кэширует иконки, поэтому копировать exe под новым именем:

```js
// electron <этот файл.cjs> <путь к exe>
const { app } = require('electron')
app.whenReady().then(async () => {
  const icon = await app.getFileIcon(process.argv[2], { size: 'large' })
  require('node:fs').writeFileSync('icon.png', icon.toPNG())
  app.quit()
})
```

### Проверка миграции

Запуск с `--user-data-dir` проверяет изоляцию профиля, но в dev portable-режим
всё равно использует `C:\_proj\torr\data`. Проверять так: временно убрать
`data` (или переименовать), запустить, убедиться, что создан
`data\settings.json`, а `%APPDATA%\torring` не изменился по `LastWriteTime`.

---

## 10. Тесты

`node --test`, 25 тестов:

| Файл | Что покрыто |
|---|---|
| `settings.test.js` | нормализация, мусор, v1→v2, атомарная запись, `.bak`, битый файл |
| `selection.test.js` | общие куски, валидация индексов, «выбрано всё» |
| `paths.test.js` | корень раздачи, каталоги файлов, удаление пустых |
| `torrent-manager.test.js` | перенос с сохранением выбора и паузы, пропуск без метаданных |
| `user-data.test.js` | проверка записи, миграция настроек/кэша, резолв путей |

Не покрыто: IPC, Range-запросы стриминг-сервера, битый `.torrent`, удаление
с файлами на реальном торренте, сам запуск Electron в CI.

---

## 11. Грабли (проверено)

1. `app.setName('torring')` — до первого `getPath('userData')`, иначе профиль
   уедет в `%APPDATA%\Electron`.
2. `APPDATA` в окружении не меняет `app.getPath('appData')`; для тестов —
   `--user-data-dir`.
3. WebTorrent: `infoHash` появляется асинхронно, `client.add()` сразу его не
   даёт. Отсюда `waitForInfoHash` с таймаутом 15 с.
4. Выбор файлов: куски на границах общие, `deselect()` у соседа ломает
   выбранный файл. Только «снять всё и выбрать заново».
5. Пока торрент не `ready`, сохранённый выбор лежит в `_restoreSelection`:
   иначе пауза/выход до метаданных затрёт его на «все файлы».
6. `torrent.destroy()` асинхронный — ждать callback, иначе файлы могут
   остаться заблокированными (особенно на Windows).
7. Перенос между дисками: `rename` даёт `EXDEV`, нужно копирование с проверкой
   свободного места; при ошибке — откат.
8. `path` у торрента — абсолютный, у каждого свой; нельзя полагаться только на
   глобальный `downloadPath`.
9. Кэш метаданных: в настройках только имя файла, старые абсолютные пути
   поддерживаются `resolveMetadataFile`.
10. `win.icon` резолвится относительно `buildResources` (`build`), поэтому
    `icon.ico`, а не `build/icon.ico`.
11. ICO с PNG-кадрами Windows может не отобразить — нужны BMP-кадры.
12. `app.getFileIcon`/проводник кэшируют иконку — проверять копию с новым
    именем.
13. `npmRebuild: true` падает без Python/VS Build Tools; prebuilds достаточно.
14. Portable: `app.getPath('exe')` — временная папка, база данных —
    `PORTABLE_EXECUTABLE_DIR`.
15. uTP отключён (`utp: false`): `utp-native` роняет Electron при выходе с
    активными uTP-соединениями (`0xC0000005`).
16. PowerShell 5.1: перенаправленный вывод в UTF-16, кириллица в консоли
    ломается. Файлы — UTF-8, проверять через Node
    (`fs.readFileSync(..., 'utf8')`).
17. `dist/` и `data/` в `.gitignore`; `build/` (иконки) и `doc/` — нет.
18. Настройки не сохраняются во время переноса и до конца восстановления —
    это защита, а не баг.
19. Второй экземпляр не запускается; при отладке убивать процесс целиком
    (`taskkill /PID <id> /T /F`), иначе останется трей.
20. CSP разрешает только `self` и `127.0.0.1` — внешние CDN/скрипты не
    подключатся без правки политики.

---

## 12. Открытые задачи

Приоритет сверху вниз (из `improvements.md`):

1. **Предупреждения WebTorrent.** `TorrentManager` эмитит `warning`, но в
   `main.js` подписки нет — сообщения теряются. Подписаться и показывать
   тост с дедупликацией.
2. **Smoke и интеграционные тесты.** IPC, Range-запросы, битый `.torrent`,
   удаление с файлами; smoke-запуск Electron в CI.
3. **CI и релиз.** Workflow: install → test → lint → typecheck → сборка
   portable; иконка готова, подписи нет. SmartScreen: EV-сертификат (сразу
   без предупреждений), OV (репутация копится), Microsoft Trusted Signing,
   Microsoft Store.
4. **Обслуживание кэша метаданных.** Удалять `data\torrents\*.torrent`, чьих
   `infoHash` нет в настройках.

Ограничения, которые не исправить кодом: следы Windows (Recent, реестр),
`%TEMP%`, предупреждение SmartScreen у неподписанного exe.

---

## 13. Быстрые рецепты

**Заменить иконку.** Новые `build/torrent*.png` (квадрат, 16–512,
прозрачность) → `npm run icon` → `npm run dist` → проверить на копии exe.

**Поменять имя приложения.** `APP_NAME` в `main.js`, `name` в
`package.json`, `productName` в `electron-builder.yml`; проверить миграцию
`userData`.

**Добавить поле настроек.** `settings.js` (`normalizeSettings`,
`SETTINGS_VERSION`), `persisted()` в `torrent-manager.js`, при необходимости
миграция в `user-data.js`, тест в `test/settings.test.js`.

**Добавить IPC.** `ipcMain.handle` в `registerIpc`, метод в `preload.cjs`,
вызов в `app.js`; ошибки возвращать как `{ ok: false, error }`.

**Обновить Electron.** `npm i -D electron@<версия>` → `npm run dist` → смоук
обоих exe → проверить нативные prebuilds.

**Сбросить данные для теста.** Удалить `data\` (dev) или `dist\data`
(portable); после запуска данные скопируются из `%APPDATA%\torring`.

---

## 14. Журнал работ (03.12.2026)

- Исправлены 5 багов: `infoHash` в `add()`, выбор файлов до `ready`,
  копирование `"null"`, `folderFor()`, кэш `.torrent`.
- Точечный рендер UI, блокировка повторных действий, фактический путь
  торрента, подпись «Новые загрузки».
- `eslint.config.js`, `tsconfig.json`, `src/types/webtorrent.d.ts`,
  `npm run lint` / `npm run typecheck`.
- Удаление опустевших папок при удалении торрента.
- Ошибки плеера с расшифровкой `MediaError`.
- Перенос данных при смене папки с откатом и ожиданием при выходе.
- Переименование `torr` → `torring`, миграция `userData`, `window.torring`.
- Portable-режим: данные в `data\`, откат на `%APPDATA%`, относительный
  `torrentFile`.
- Сборка `electron-builder`: `dir` + `portable`, `npmRebuild: false`.
- Иконка-магнит: `build/torrent*.png` → BMP-ICO, чистка шахматки.
- Проверки: 25/25 тестов, lint/typecheck чисто, смоук dev/unpacked/portable.

---

## 15. Чек-лист перед коммитом

- [ ] `npm test`, `npm run lint`, `npm run typecheck` — без ошибок.
- [ ] `npm run pack` (или `dist`) и смоук exe.
- [ ] Нет `data/` и `dist/` в `git status` (игнорируются).
- [ ] Не затронуты чужие незакоммиченные файлы без необходимости.
- [ ] Обновлены `README.md` / `improvements.md`, если менялось поведение.
- [ ] В коммит не попали токены, сертификаты, личные пути.
