// Foundational everyday computer literacy (general OS, files, browsers, Office suites).
// Zero domain-specific task workflows or hardcoded schemas: these are baseline skills
// every normal computer user already knows so users never have to teach "click Start".

const BUILTIN_KNOWLEDGE = Object.freeze([
  {
    id: "knw_win_os",
    topic: "Windows OS & Window Management",
    category: "windows_os",
    keywords: "windows os desktop start menu taskbar settings switch window alt tab minimize maximize snap close clipboard copy paste undo find save",
    content:
      "Open apps directly via launch_app (alias, exe, ms-settings:, https://) or focus_window if listed in OPEN WINDOWS — do NOT waste turns clicking Start. Shortcuts: meta (Start), meta+i (Settings), meta+d (Desktop), alt+tab (switch app), meta+up/down/left/right (max/min/snap), ctrl+c/x/v (copy/cut/paste), ctrl+z/y (undo/redo), ctrl+a (select all), ctrl+f (find), ctrl+s (save), ctrl+p (print), f2 (rename), esc (cancel/close popup).",
  },
  {
    id: "knw_files_explorer",
    topic: "File Explorer, Folders & Files",
    category: "files",
    keywords: "file explorer folder directory files copy move rename delete create path downloads documents desktop zip extract pdf split merge",
    content:
      "Never guess C:\\Users\\Public\\Desktop — use the exact USER FOLDERS path provided (Desktop, Downloads, Documents, Pictures) or launch_app('desktop') / 'downloads' / 'documents'. When OS_UTILS is yes, prefer direct fs_list/fs_read_text/fs_mkdir/fs_write_text/fs_append_text/fs_move instead of dragging icons. In File Explorer: focus an existing File Explorer window first (never launch duplicates); ctrl+l focuses path bar (paste folder path + enter); ctrl+shift+n creates New Folder; f2 renames; ctrl+x/c/v moves or copies. For binary tasks like splitting/merging PDFs, use an allowed tool/script rather than clicking around a viewer.",
  },
  {
    id: "knw_browsers",
    topic: "Web Browsers (Any Installed Browser)",
    category: "browser",
    keywords: "browser web url website tab new tab close chrome edge brave firefox ulaa opera mail email webmail search bookmark download",
    content:
      "Use focus_window if the browser is already open, else launch_app with browser name (e.g. chrome, edge, brave, firefox, ulaa) or an https:// URL directly. Batch navigation: [press ctrl+l, type URL, press enter]. Shortcuts: ctrl+t (new tab), ctrl+w (close tab), ctrl+shift+t (reopen tab), ctrl+tab / ctrl+1..8 (switch tabs), f5 or ctrl+r (reload), alt+left/right (back/forward), ctrl+f (find on page), ctrl+j (downloads), ctrl+shift+n/p (private window).",
  },
  {
    id: "knw_office_excel",
    topic: "Spreadsheets (Excel / Calc / Sheets)",
    category: "office",
    keywords: "excel spreadsheet sheet workbook xlsx csv cell column row formula filter sort table pivot chart sum",
    content:
      "Launch via launch_app('excel') or open the .xlsx/.csv file directly. Navigation: ctrl+g (Go To cell, e.g. B2 + enter), ctrl+home (A1), ctrl+arrow (jump to data edge), f2 (edit cell), Tab/Shift+Tab (right/left), Enter (down/commit), ctrl+shift+l (toggle filter), ctrl+shift+arrow (select range), ctrl+d/r (fill down/right), ctrl+s (save), f12 (Save As). Type formulas starting with '=' (e.g. =SUM(B2:B10)).",
  },
  {
    id: "knw_office_word",
    topic: "Word Processors (Word / Writer / Docs)",
    category: "office",
    keywords: "word document doc docx write report letter template format heading bold italic find replace save pdf export",
    content:
      "Launch via launch_app('word') or open the .docx directly. Shortcuts: ctrl+n (new doc), ctrl+o (open), ctrl+b/i/u (bold/italic/underline), ctrl+k (hyperlink), ctrl+h (find & replace), ctrl+enter (page break), ctrl+shift+n (normal style), ctrl+s (save), f12 (Save As / choose PDF).",
  },
  {
    id: "knw_office_ppt",
    topic: "Presentations (PowerPoint / Impress / Slides)",
    category: "office",
    keywords: "powerpoint ppt pptx slides presentation deck new slide duplicate present slideshow",
    content:
      "Launch via launch_app('powerpoint') or open the .pptx directly. Shortcuts: ctrl+m (new slide), ctrl+d (duplicate selected slide/object), f5 (start slideshow from start), shift+f5 (from current slide), ctrl+g (group), ctrl+s (save), f12 (Save As / export PDF).",
  },
  {
    id: "knw_email_webmail",
    topic: "Email & Web Apps Navigation",
    category: "browser",
    keywords: "email mail inbox compose reply send attachment account switch profile dropdown sign in",
    content:
      "Open webmail via https:// URL (or installed mail app). For account switching, click the profile avatar in the top-right corner and select the matching email address. Wait for compose modals to finish opening before typing To/Subject/Body; use Tab to move cleanly between To -> Subject -> Body. Confirm irreversible sends in Supervised mode.",
  },
  {
    id: "knw_editors_terminal",
    topic: "Text Editors, Notes & Terminal",
    category: "windows_os",
    keywords: "notepad notes text txt terminal powershell cmd vscode code editor command script",
    content:
      "Launch notepad via launch_app('notepad'), terminal via launch_app('powershell') or 'cmd', code editor via focus_window/launch_app('vscode'). Use ctrl+s to save, ctrl+o to open, ctrl+f/h to find/replace. Prefer OS_UTILS fs_read_text/fs_write_text/fs_append_text for fast exact text-file updates when enabled.",
  },
]);

const STOP_WORDS = new Set([
  "the", "and", "for", "with", "that", "this", "from", "into", "then", "when", "have",
  "will", "your", "about", "what", "how", "can", "use", "using", "just", "like", "make",
  "want", "need", "should", "also", "all", "one", "some", "them", "they", "there", "here",
]);

function tokenize(text) {
  return String(text || "")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .split(/\s+/)
    .filter((t) => t.length >= 2 && !STOP_WORDS.has(t));
}

function seedBuiltinKnowledge(memory) {
  if (!memory?.upsertKnowledge) return 0;
  let count = 0;
  for (const item of BUILTIN_KNOWLEDGE) {
    memory.upsertKnowledge({
      id: item.id,
      topic: item.topic,
      category: item.category,
      keywords: item.keywords,
      content: item.content,
      source: "builtin",
      preserveUserEdits: true,
    });
    count++;
  }
  return count;
}

function searchKnowledge(memory, query, { limit = 3, recordUse = false, minScore = 1 } = {}) {
  if (!memory?.listKnowledge) return [];
  const qTokens = [...new Set(tokenize(query))];
  if (!qTokens.length) return [];
  const all = memory.listKnowledge();

  const scored = [];
  for (const entry of all) {
    const topicLower = entry.topic.toLowerCase();
    const kwTokens = new Set(tokenize(entry.keywords));
    const topicTokens = new Set(tokenize(entry.topic));
    const bodyTokens = new Set(tokenize(entry.content));
    let score = 0;
    let matchedCount = 0;
    for (const tok of qTokens) {
      let tokScore = 0;
      if (topicTokens.has(tok)) tokScore = 3;
      else if (kwTokens.has(tok)) tokScore = 2;
      else if (bodyTokens.has(tok)) tokScore = 1;
      else if (topicLower.includes(tok) && tok.length >= 4) tokScore = 2;
      if (tokScore > 0) {
        score += tokScore;
        matchedCount++;
      }
    }
    // Slight preference for previously web-learned or user-added exact matches.
    if (score >= minScore) {
      const bonus = entry.source === "user" ? 0.5 : entry.source === "web" ? 0.25 : 0;
      const coverage = matchedCount / qTokens.length;
      scored.push({ entry, score: score + bonus, matchedCount, coverage });
    }
  }

  scored.sort((a, b) => b.score - a.score || (b.entry.useCount || 0) - (a.entry.useCount || 0));
  const picked = scored.slice(0, limit);
  if (recordUse) {
    for (const item of picked) {
      try {
        memory.markKnowledgeUsed(item.entry.id);
        item.entry.useCount = (item.entry.useCount || 0) + 1;
      } catch {
        // Non-fatal counter update.
      }
    }
  }
  return picked;
}

function formatKnowledgeForPrompt(scoredOrEntries, { maxChars = 750 } = {}) {
  const list = (Array.isArray(scoredOrEntries) ? scoredOrEntries : []).map((x) => x.entry || x).filter(Boolean);
  if (!list.length) return "";
  const lines = [];
  let total = 0;
  for (const entry of list) {
    const line = `- ${entry.topic}: ${entry.content}`;
    if (total + line.length > maxChars && lines.length > 0) break;
    lines.push(line.slice(0, maxChars));
    total += line.length;
  }
  return lines.join("\n");
}

module.exports = {
  BUILTIN_KNOWLEDGE,
  seedBuiltinKnowledge,
  searchKnowledge,
  formatKnowledgeForPrompt,
  tokenize,
};
