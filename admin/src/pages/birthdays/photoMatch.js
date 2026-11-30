/**
 * Which employee a photo is, from its file name. Pure.
 *
 * The owner's photos (30 November 2026) are named the way the staff list is
 * written: "NAMUNOV TESTBEK ULUG'BEK O'G'LI.png" — surname, given name,
 * father's name and "o'g'li" / "qizi" — and a few the other way round
 * ("Testbek Namunov.jpg"). An employee is a photo's match when EVERY word of
 * their first and last name is in the file name, in any order:
 *
 *   - apostrophes, case and accents do not count ("TESTG'ANIYEV" is
 *     "TESTGANIYEV"), and "o'g'li" / "qizi" are not names;
 *   - the usual Uzbek spellings are one name: KH = X, DJ / ZH = J, YE = E…;
 *   - a long word may be one letter off ("TESTKMADJANOV" / "TESTMADJANOV");
 *   - a surname alone never makes a match: a name with both parts beats a
 *     name with one, and two equally good matches are left for a person.
 *
 * Nothing is saved from here: the page shows every match, and a person can
 * change any of them before "Save".
 */

const PATRONYMIC = new Set(["OGLI", "OGLY", "UGLI", "QIZI", "KIZI", "KYZY", "QIZ"]);
const IMAGE = /\.(jpe?g|png|webp)$/i;
const MIME = { jpg: "image/jpeg", jpeg: "image/jpeg", png: "image/png", webp: "image/webp" };

/** One word, written the way it is compared. */
export function canonWord(word) {
  return String(word || "")
    .normalize("NFD").replace(/[̀-ͯ]/g, "")
    .toUpperCase()
    .replace(/[`'’ʻʼ‘´]/g, "")
    .replace(/[^A-Z]/g, "")
    .replace(/KH/g, "X")
    .replace(/GH/g, "G")
    .replace(/(DJ|ZH)/g, "J")
    .replace(/YE/g, "E")
    .replace(/YO/g, "O")
    .replace(/YU/g, "U")
    .replace(/YA/g, "A");
}

/** The name words of a text: no "o'g'li", nothing shorter than two letters. */
export function nameWords(text) {
  return String(text || "")
    .split(/[\s_.,\-()]+/)
    .map(canonWord)
    .filter((w) => w.length >= 2 && !PATRONYMIC.has(w));
}

/** Two words are the same name: equal, or one letter apart when both are long. */
function sameWord(a, b) {
  if (a === b) return 2;
  if (Math.min(a.length, b.length) < 6 || Math.abs(a.length - b.length) > 1) return 0;
  // One insertion, deletion or substitution.
  let i = 0;
  let j = 0;
  let edits = 0;
  while (i < a.length && j < b.length) {
    if (a[i] === b[j]) { i += 1; j += 1; continue; }
    edits += 1;
    if (edits > 1) return 0;
    if (a.length > b.length) i += 1;
    else if (b.length > a.length) j += 1;
    else { i += 1; j += 1; }
  }
  edits += (a.length - i) + (b.length - j);
  return edits <= 1 ? 1 : 0;
}

/** The file name without folders or extension. */
export function baseName(path) {
  const name = String(path || "").split(/[\\/]/).pop() || "";
  return name.replace(/\.[^.]+$/, "");
}

export function isImageName(path) {
  const name = String(path || "").split(/[\\/]/).pop() || "";
  return IMAGE.test(name) && !name.startsWith(".") && !/(^|[\\/])__MACOSX[\\/]/.test(String(path));
}

export function mimeOf(path) {
  const ext = (String(path || "").match(/\.([a-z]+)$/i) || [])[1];
  return MIME[String(ext || "").toLowerCase()] || null;
}

/**
 * How well a file name names an employee: 0 when it does not, else higher
 * for more words and exact spellings. Every word of the employee's name must
 * be found; a name with no last name counts less than a full one.
 */
export function scoreName(fileWords, employee) {
  const first = nameWords(employee.first_name);
  const last = nameWords(employee.last_name);
  const wanted = [...first, ...last];
  if (!wanted.length) return 0;
  let score = 0;
  const used = new Set();
  for (const want of wanted) {
    let best = 0;
    let at = -1;
    fileWords.forEach((have, k) => {
      if (used.has(k)) return;
      const s = sameWord(want, have);
      if (s > best) { best = s; at = k; }
    });
    if (!best) return 0;
    used.add(at);
    score += best;
  }
  // A full name (first AND last) outranks any single word.
  return (first.length && last.length ? 10 : 0) + score;
}

/**
 * @param {{name: string}[]} files        the photos, by file name
 * @param {object[]} employees            the staff list (id, first_name, last_name, has_photo)
 * @returns {{name: string, employeeId: number|null, status: string}[]} in the files' order:
 *   `matched`, `check` (a given name alone matched), `ambiguous` (two people
 *   fit equally — choose), `none`, or `duplicate` (a better photo of the same
 *   person is in the list)
 */
export function matchPhotos(files, employees) {
  const rows = files.map((file) => {
    const words = nameWords(baseName(file.name));
    const scored = employees
      .map((e) => ({ id: e.id, score: scoreName(words, e) }))
      .filter((s) => s.score > 0)
      .sort((a, b) => b.score - a.score);
    if (!scored.length) return { name: file.name, employeeId: null, status: "none", score: 0 };
    if (scored.length > 1 && scored[1].score === scored[0].score) {
      return { name: file.name, employeeId: null, status: "ambiguous", score: scored[0].score };
    }
    // A match on a given name alone (an employee with no last name on the list) is offered, marked to check.
    const status = scored[0].score >= 10 ? "matched" : "check";
    return { name: file.name, employeeId: scored[0].id, status, score: scored[0].score };
  });
  // One photo per person: the best-named file keeps them; the rest step aside.
  const best = new Map();
  rows.forEach((row, i) => {
    if (row.employeeId == null) return;
    const held = best.get(row.employeeId);
    if (held == null || rows[held].score < row.score) best.set(row.employeeId, i);
  });
  return rows.map((row, i) => {
    const { score, ...rest } = row;
    if (row.employeeId != null && best.get(row.employeeId) !== i) {
      return { ...rest, employeeId: null, status: "duplicate" };
    }
    return rest;
  });
}
