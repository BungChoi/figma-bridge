# Implementation Plan: Figma Canvas & Design Token Editing (`figma-bridge`)

> Plan ini terpisah dari [`implementation_plan.md`](../implementation_plan.md) (MVP Read-Only) dan berfokus pada penambahan fitur **write / edit** canvas serta manajemen **Design Tokens** di `figma-bridge`.

## Goal Description
Menambahkan kemampuan **write / edit** langsung ke canvas Figma dan Design Tokens di `@figma-bridge/shared`, `@figma-bridge/figma-plugin`, dan `@figma-bridge/mcp-server` tanpa menghilangkan kompatibilitas dengan 5 tool read-only yang sudah ada.

Ekstensi ini berjalan sepenuhnya di dalam **Figma Plugin Sandbox** (`editorType: ["figma"]`, `documentAccess: "dynamic-page"`), sehingga tetap bekerja di akun **Figma Free/Starter** selama file dibuka dengan izin **Can edit**.

```mermaid
flowchart LR
  LLM["Gemini CLI / MCP Client"] <-- "stdio MCP JSON-RPC" --> Server["@figma-bridge/mcp-server<br/>(Read Tools + 8 Write Tools + apply_batch)"]
  Server <-- "ws://localhost:38451" --> UI["Figma Plugin UI<br/>(ui.html + Allow Edits Toggle)"]
  UI <-- "postMessage" --> Sandbox["Figma Plugin Sandbox<br/>(code.ts + serializer.ts + mutator.ts)"]
  Sandbox --> Guard{"allowEdits === true?"}
  Guard -- "false" --> Err["EDITS_DISABLED"]
  Guard -- "true" --> API["Figma Plugin API<br/>(dynamic-page + loadFontAsync + commitUndo)"]
```

---

## User Review Required

> [!IMPORTANT]
> **Keputusan Desain yang Telah Disepakati (`/grill-me`)**
> 1. **Cakupan Lengkap:** Mendukung edit properti node existing, generate/compose layout UI baru (Auto Layout, nested children, shapes, text), instansiasi komponen (`create_instance`), dan manajemen Design Tokens (`paintStyles`, `textStyles`, `effectStyles`, `variableCollections`, `variables`).
> 2. **Arsitektur Tool Hybrid Terfokus:** 8 write tools terstruktur + `apply_batch` (dengan referensi `$tempId`) + 1 read helper baru (`get_local_components`) dan perluasan opsional `SerializedNode`.
> 3. **Multi-Page Support:** Default operasi ke `figma.currentPage`, tetapi mengizinkan mutasi `nodeId` di page mana saja (`dynamic-page` auto-load) serta manajemen page (`create_page`, `switch_page`, `rename_page`).
> 4. **Token & Component Integration:** Extend `SerializedNode` (hanya bila node punya binding/style/componentProperties) dan mendukung binding `styleIds` & `boundVariables`.
> 5. **Safety & Undo:** `Allow Edits` toggle di UI plugin **default ON** (bisa dikunci ke `Read-Only` kapan saja), `figma.commitUndo()` per request, dan kebijakan **stop-on-error** untuk `apply_batch`.

---

## Proposed Changes

Perubahan disusun berurutan sesuai dependency layer: `packages/shared` -> `packages/figma-plugin` -> `packages/mcp-server` -> `README.md`.

---

### 1. Shared Protocol & DTOs (`packages/shared`)

#### [MODIFY] [protocol.ts](../packages/shared/src/protocol.ts)
Memperluas `BridgeMethod`, tipe input mutasi (paint, effect, layout, text, tokens), response batch, serta metadata opsional pada `BridgeStatus` dan `SerializedNode`.

- **Perubahan `BridgeMethod`:**
  ```ts
  export type BridgeMethod =
    | 'get_status'
    | 'get_selection'
    | 'get_node'
    | 'export_node_image'
    | 'get_local_tokens'
    | 'get_local_components'
    | 'create_node'
    | 'update_node'
    | 'update_text'
    | 'manage_hierarchy'
    | 'delete_nodes'
    | 'manage_pages_and_selection'
    | 'upsert_local_tokens'
    | 'apply_batch';
  ```
- **Perluasan `BridgeStatus` & `SerializedNode` (backwards-compatible, opsional):**
  ```ts
  export interface BridgeStatus {
    connected: boolean;
    port?: number;
    allowEdits?: boolean;
    fileName: string | null;
    pageName: string | null;
    pageId?: string | null;
    pages?: Array<{ id: string; name: string; isCurrent: boolean }>;
    selectionCount: number;
    selection?: Array<{ id: string; name: string; type: string }>;
  }

  export interface SerializedStyleRefs {
    fillStyleId?: string;
    strokeStyleId?: string;
    textStyleId?: string;
    effectStyleId?: string;
  }

  // Tambahan field opsional pada SerializedNode:
  // locked?: boolean;
  // styleIds?: SerializedStyleRefs;
  // boundVariables?: Record<string, string | string[]>;
  // componentProperties?: Record<string, { type: string; value: unknown }>;
  ```
- **DTO Baru untuk Read & Write:**
  - `GetLocalComponentsParams` & `SerializedComponentSummary` (`id`, `name`, `key`, `type: 'COMPONENT' | 'COMPONENT_SET'`, `description?`, `pageId`, `pageName`, `variantGroupProperties?`, `componentPropertyDefinitions?`).
  - `PaintInput` (mendukung `SOLID` dengan hex `#RRGGBB`/`#RRGGBBAA` atau `rgba(...)`, `GRADIENT_LINEAR`/`RADIAL`/`ANGULAR`/`DIAMOND`, `opacity`, `visible`, dan opsional `boundColorVariableId`).
  - `EffectInput` (`DROP_SHADOW`, `INNER_SHADOW`, `LAYER_BLUR`, `BACKGROUND_BLUR`).
  - `LayoutInput` (`layoutMode`, `primaryAxisAlignItems`, `counterAxisAlignItems`, `layoutWrap`, `itemSpacing`, `counterAxisSpacing`, `padding`, `sizingHorizontal`, `sizingVertical`, `layoutPositioning`).
  - `CreateNodeParams` (termasuk `tempId?` dan `children?: CreateNodeParams[]` untuk nested UI tree dalam sekali call).
  - `UpdateNodeParams`, `UpdateTextParams`, `ManageHierarchyParams`, `DeleteNodesParams`, `ManagePagesAndSelectionParams`, `UpsertLocalTokensParams`.
  - `BatchOperation` & `ApplyBatchResult`:
    ```ts
    export interface BatchOperation {
      method:
        | 'create_node'
        | 'update_node'
        | 'update_text'
        | 'manage_hierarchy'
        | 'delete_nodes'
        | 'manage_pages_and_selection'
        | 'upsert_local_tokens';
      params: Record<string, unknown>;
    }

    export interface ApplyBatchResult {
      ok: boolean;
      completedCount: number;
      totalCount: number;
      tempIds: Record<string, string>; // mapping "$tempId" -> real Figma nodeId
      results: Array<{ index: number; method: string; result?: unknown }>;
      failedStep?: {
        index: number;
        method: string;
        code: string;
        message: string;
      };
    }
    ```

---

### 2. Figma Desktop Plugin (`packages/figma-plugin`)

#### [MODIFY] [serializer.ts](../packages/figma-plugin/src/serializer.ts)
- Tambahkan serialisasi opsional (hanya di-attach jika non-empty) pada `serializeNode`:
  - `locked: true` jika `node.locked === true`.
  - `styleIds` (`fillStyleId`, `strokeStyleId`, `textStyleId`, `effectStyleId` — skip jika empty string atau `figma.mixed`).
  - `boundVariables` (ekstrak ID variable dari `node.boundVariables` bila ada).
  - `componentProperties` untuk `INSTANCE`.
- Tambahkan helper `serializeLocalComponents(params)` untuk `get_local_components`:
  - Mendukung filter `query` (case-insensitive substring pada `name`/`description`), `pageId`, dan `loadAllPages` (default `false` agar cepat di file besar; jika `true`, panggil `await figma.loadAllPagesAsync()`).

#### [NEW] [mutator.ts](../packages/figma-plugin/src/mutator.ts)
Memisahkan seluruh logika write dari `code.ts` agar modular, mudah diuji, dan aman:

- **Color & Paint Parsing:**
  - Parse `#RGB`, `#RRGGBB`, `#RRGGBBAA`, dan `rgba(r, g, b, a)` menjadi Figma `RGB` (`0..1`) + `opacity`.
  - Validasi ketat dengan error `INVALID_PARAMS` jika format warna tidak valid.
- **Dynamic Page & Node Resolver (`resolveNodeWithPageLoad`):**
  - Gunakan `await figma.getNodeByIdAsync(nodeId)`.
  - Jika node berada di dalam `PageNode` yang belum ter-load, pastikan parent page ter-load (`await page.loadAsync()`).
  - Helper `assertMutableNode(node)` untuk menolak mutasi pada `DocumentNode` atau node `locked === true` (kecuali saat request eksplisit meng-unlock `locked: false`), serta pesan error spesifik jika operasi struktural ditargetkan ke dalam `INSTANCE`.
- **Safe Font Loading (`loadFontsForTextNode`):**
  - Sebelum mengubah `characters` atau range style pada `TextNode`, load semua font existing via `node.getRangeAllFontNames(0, node.characters.length)` dan font target baru via `await figma.loadFontAsync(fontName)`.
  - Jika font tidak tersedia di sistem/Figma, lempar `FONT_LOAD_FAILED` dengan nama font yang jelas.
- **Mutasi per Handler:**
  1. `handleCreateNode(params, tempIdMap?)`: membuat `FRAME`, `RECTANGLE`, `ELLIPSE`, `LINE`, `TEXT`, `COMPONENT`, atau `INSTANCE` (via `componentNode.createInstance()`), menyetel ukuran/posisi, auto-layout, style/variable bindings, serta membangun `children` secara rekursif. Menyimpan mapping `tempId -> node.id`.
  2. `handleUpdateNode(params, tempIdMap?)`: update parsial hanya field yang dikirim, termasuk `setFillStyleIdAsync` / `setStrokeStyleIdAsync` / `setEffectStyleIdAsync` dan `setBoundVariable`.
  3. `handleUpdateText(params, tempIdMap?)`: update teks global atau per-range (`setRangeFontName`, `setRangeFontSize`, `setRangeFills`, dll) + `setTextStyleIdAsync`.
  4. `handleManageHierarchy(params, tempIdMap?)`: `move`, `clone`, `group`, `ungroup`, `create_component`.
  5. `handleDeleteNodes(params, tempIdMap?)`: validasi agar tidak menghapus semua `PAGE` di dokumen atau anak internal `INSTANCE`.
  6. `handleManagePagesAndSelection(params, tempIdMap?)`: `switch_page` (via `await figma.setCurrentPageAsync(page)`), `create_page`, `rename_page`, serta update `figma.currentPage.selection` dan `figma.viewport.scrollAndZoomIntoView`.
  7. `handleUpsertLocalTokens(params)`: create/update `PaintStyle`, `TextStyle`, `EffectStyle`, `VariableCollection`, dan `Variable` (termasuk `addMode` / `renameMode` / `setValueForMode`).
  8. `handleApplyBatch(params)`: eksekusi sekuensial `operations[]`, resolve referensi `$tempId` pada field ID (`nodeId`, `parentId`, `targetParentId`, `nodeIds`, `selectionIds`, `componentId`, `variableId`, `styleId`), **stop-on-error**, lalu memanggil `figma.commitUndo()` agar perubahan yang sudah terjadi menjadi 1 undo step yang bersih.

#### [MODIFY] [code.ts](../packages/figma-plugin/src/code.ts)
- Tambah state `allowEdits` (default `true`, dipersist ke `figma.clientStorage` dengan key `'figma-bridge:allow-edits'`).
- Kirim `allowEdits` dalam `ui-init` ke UI dan sertakan `allowEdits` serta `pages` pada `get_status`.
- Tangani pesan UI `ui-toggle-allow-edits`.
- Di `handleRequest`:
  - Tambah `case 'get_local_components'`.
  - Untuk seluruh 8 write methods: cek `if (!allowEdits)` -> lempar `PluginRequestError('EDITS_DISABLED', ...)`.
  - Setelah write method sukses, panggil `figma.commitUndo()` dan (jika UI tersembunyi/background) tampilkan toast singkat via `figma.notify(...)` yang informatif namun tidak mengganggu.
- Sesuaikan `EXPANDED_SIZE.height` (dari `156` ke sekitar `188`) untuk menampung bar toggle `Allow Edits` / `Read-Only`.

#### [MODIFY] [ui.html](../packages/figma-plugin/src/ui.html) & [ui.ts](../packages/figma-plugin/src/ui.ts)
- Tambahkan kontrol toggle kompak **`Allow Edits`** (default ON) dengan badge indikator status (`Edit ON` hijau / `Read-Only` amber) yang sinkron dengan `clientStorage` dan `localStorage` fallback.
- Saat plugin di-minimize ke compact bar, tampilkan badge kecil `[RO]` bila `Allow Edits` sedang dimatikan agar user sadar bridge dalam mode terkunci.

---

### 3. MCP Server & Hub (`packages/mcp-server`)

#### [MODIFY] [bridge-hub.ts](../packages/mcp-server/src/bridge-hub.ts)
- Pertahankan default timeout `15_000ms` untuk request biasa, dan gunakan timeout lebih longgar (misal `30_000ms` / `45_000ms`) ketika memanggil `apply_batch` atau `get_local_components` dengan `loadAllPages: true` agar tidak prematur timeout pada file besar.

#### [MODIFY] [server.ts](../packages/mcp-server/src/server.ts)
- Pertahankan `READ_ONLY_ANNOTATIONS` untuk 5 tool lama + `get_local_components`.
- Tambahkan constant annotations untuk mutasi:
  ```ts
  const WRITE_ANNOTATIONS = {
    readOnlyHint: false,
    destructiveHint: false,
    idempotentHint: false,
    openWorldHint: false,
  } as const;

  const DESTRUCTIVE_WRITE_ANNOTATIONS = {
    readOnlyHint: false,
    destructiveHint: true,
    idempotentHint: false,
    openWorldHint: false,
  } as const;
  ```
- Daftarkan 1 read tool baru (`get_local_components`) dan 8 write tools (`create_node`, `update_node`, `update_text`, `manage_hierarchy`, `delete_nodes` dengan `DESTRUCTIVE_WRITE_ANNOTATIONS`, `manage_pages_and_selection`, `upsert_local_tokens`, `apply_batch`) menggunakan validasi `zod` yang ketat dan deskripsi parameter yang jelas agar LLM jarang salah kirim payload.

---

### 4. Dokumentasi & Unit Tests

#### [MODIFY] [bridge-hub.test.ts](../packages/mcp-server/test/bridge-hub.test.ts)
- Perluas integration test `InMemoryTransport` untuk memverifikasi:
  - Total 14 MCP tools terdaftar dan memiliki annotations yang benar (`readOnlyHint`, `destructiveHint`).
  - Validasi schema `zod` untuk `create_node`, `update_node`, `update_text`, `upsert_local_tokens`, `delete_nodes`, dan `apply_batch`.
  - Propagasi error seperti `EDITS_DISABLED`, `FONT_LOAD_FAILED`, dan `apply_batch` partial stop-on-error payload.

#### [NEW] [mutator.test.ts](../packages/figma-plugin/test/mutator.test.ts)
- Unit test parsing warna (`#RGB`, `#RRGGBB`, `#RRGGBBAA`, `rgba(...)`), resolusi `$tempId`, dan logika guard `EDITS_DISABLED` dengan mock minimal objek `figma`.

#### [MODIFY] [README.md](../README.md)
- Update daftar MCP tools (read tools + write tools), jelaskan fitur toggle **Allow Edits / Read-Only**, `apply_batch`, dan catatan safety (`Cmd/Ctrl + Z` undo & instance constraints).

---

## Verification Plan

### Automated Tests
Jalankan perintah berantai dari root repository:
```bash
npm run typecheck && npm run build && npm test
```
- `typecheck`: Memastikan TypeScript strict compilation lulus di `shared`, `mcp-server`, dan `figma-plugin` (terhadap `@figma/plugin-typings`).
- `build`: Menghasilkan `packages/mcp-server/dist/index.js`, `packages/figma-plugin/dist/code.js`, dan `packages/figma-plugin/dist/ui.html` tanpa error esbuild/QuickJS.
- `test`: Menjalankan `node --test` untuk memverifikasi seluruh 14 MCP tools, validasi `zod`, error propagation (`EDITS_DISABLED`, dll), dan batch correlation.

### Manual Verification
1. Build repo dan reload plugin **Figma Local Bridge** di Figma Desktop (`Plugins -> Development -> Figma Local Bridge -> Open Bridge UI`).
2. Pastikan UI menampilkan status **Connected** dan toggle **Allow Edits** aktif (ON).
3. Verifikasi via Gemini CLI (`/mcp`): ke-14 tools muncul dengan deskripsi lengkap.
4. Uji skenario end-to-end di file Figma Draft:
   - **Read-Only Lock Test:** Matikan toggle **Allow Edits** di UI plugin -> panggil `create_node` dari Gemini CLI -> pastikan ditolak dengan `[EDITS_DISABLED]` sementara `get_selection` tetap berjalan.
   - **Create + Batch + Token Test:** Aktifkan kembali **Allow Edits** -> panggil `upsert_local_tokens` (buat paint style & variable), lalu `apply_batch` (buat card frame auto-layout + nested text + rectangle dengan `$tempId` & bind token) -> pastikan muncul rapi di canvas dan bisa di-undo sekali tekan `Cmd/Ctrl + Z`.
   - **Text & Instance Test:** Uji `update_text` (ganti teks & font size) dan `get_local_components` -> `create_node` (`type: "INSTANCE"`).
   - **Multi-page & Delete Test:** Uji `manage_pages_and_selection` untuk switch/create page dan `delete_nodes` pada node uji.
