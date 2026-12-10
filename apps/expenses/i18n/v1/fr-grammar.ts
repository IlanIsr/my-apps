/**
 * French grammar shared by the dictionaries (QA-FINAL-04): « de » and « à partir de » before a month elide before a
 * vowel or a mute h — « d’octobre », « d’avril », « d’août », « de mars ». The month label is the formatted one
 * (« octobre 2026 »); only its first letter matters.
 */
const ELIDES = /^[aàâeéèêëiîïoôuùûüyh]/i;

/** « de octobre 2026 » → « d’octobre 2026 »; « de mars 2026 » stays. */
export const deMonth = (label: string) => (ELIDES.test(label.trim()) ? `d’${label}` : `de ${label}`);
