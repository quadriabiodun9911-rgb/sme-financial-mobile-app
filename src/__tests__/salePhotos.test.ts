import { decodeBase64 } from '../utils/salePhotos';

function bytesToString(bytes: Uint8Array): string {
    return Array.from(bytes).map(b => String.fromCharCode(b)).join('');
}

describe('decodeBase64', () => {
    it('decodes a simple ASCII string with no padding needed', () => {
        // "Man" -> "TWFu"
        const bytes = decodeBase64('TWFu');
        expect(bytesToString(bytes)).toBe('Man');
    });

    it('decodes a string requiring one padding character', () => {
        // "Ma" -> "TWE="
        const bytes = decodeBase64('TWE=');
        expect(bytesToString(bytes)).toBe('Ma');
    });

    it('decodes a string requiring two padding characters', () => {
        // "M" -> "TQ=="
        const bytes = decodeBase64('TQ==');
        expect(bytesToString(bytes)).toBe('M');
    });

    it('decodes a longer known phrase correctly', () => {
        // "Hello, World!" -> "SGVsbG8sIFdvcmxkIQ=="
        const bytes = decodeBase64('SGVsbG8sIFdvcmxkIQ==');
        expect(bytesToString(bytes)).toBe('Hello, World!');
    });

    it('produces the exact byte length implied by the input (no off-by-one from padding)', () => {
        expect(decodeBase64('TWFu')).toHaveLength(3); // "Man"
        expect(decodeBase64('TWE=')).toHaveLength(2); // "Ma"
        expect(decodeBase64('TQ==')).toHaveLength(1); // "M"
    });

    it('ignores embedded whitespace/newlines (defensive -- real ImagePicker output never has any)', () => {
        const bytes = decodeBase64('TWF\nu');
        expect(bytesToString(bytes)).toBe('Man');
    });

    it('returns an empty array for an empty string', () => {
        expect(decodeBase64('')).toHaveLength(0);
    });
});
