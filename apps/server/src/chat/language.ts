/**
 * Which language a person writes in, and whether a bot's message is in it. A bot sees mostly
 * English (its instructions, tool results, system notes, teammates), and drifted into it while the
 * person wrote German. Common short words decide: they are in every sentence and in no name.
 */

const GERMAN = new Set(
  'der die das und ist nicht ich du wir ihr sie es mit für auf ein eine einen dem den des zu von im bei auch noch schon wie wenn dann aber oder bitte jetzt mach mache baue prüfe sind wird werden hat habe kann soll muss über unter nach vor dass sich mir mich dir dein deine mein meine alle alles wir uns'.split(
    ' ',
  ),
);
const ENGLISH = new Set(
  'the and is are not with for on of to it this that what when then but or please now make build check were would can should must have has had you your we our they their be been from by at as which there here done next'.split(
    ' ',
  ),
);

/** German minus English small words, over the words of a text; above 0 reads as German. */
export function germanScore(text: string): { german: number; english: number } {
  let german = 0;
  let english = 0;
  for (const w of text.toLowerCase().match(/[a-zäöüß]+/g) ?? []) {
    if (GERMAN.has(w)) german++;
    else if (ENGLISH.has(w)) english++;
  }
  // Umlauts and ß are German beyond doubt.
  german += (text.match(/[äöüßÄÖÜ]/g) ?? []).length > 2 ? 2 : 0;
  return { german, english };
}

/** The person's language, from what they themselves wrote last: 'de', 'en' or null (unsure). */
export function personLanguage(said: string[]): 'de' | 'en' | null {
  let de = 0;
  let en = 0;
  for (const text of said.filter((t) => t.trim().length >= 12).slice(-6)) {
    const s = germanScore(text);
    if (s.german > s.english) de++;
    else if (s.english > s.german) en++;
  }
  if (de === 0 && en === 0) return null;
  return de >= en ? 'de' : 'en';
}

/** A message of some length written in English (code and names aside). */
export function readsEnglish(text: string): boolean {
  const prose = text.replace(/```[\s\S]*?```/g, ' ').replace(/`[^`]*`/g, ' ');
  const s = germanScore(prose);
  return s.english >= 6 && s.english > 2 * s.german;
}
