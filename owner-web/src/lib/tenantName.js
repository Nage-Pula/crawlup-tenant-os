// A name made only of digits and phone punctuation is almost always a phone number or a rent amount typed in the wrong box.
// The server refuses these for a new or changed name too. An existing bad name can still be saved unchanged, edited or deleted.
export const looksLikeNumber = (name) => /^[\d\s+().-]+$/.test(String(name || '').trim()) && String(name || '').trim().length > 0;
export const NUMBER_NAME = 'This looks like a number, not a name. Did you type a phone number or an amount here?';
