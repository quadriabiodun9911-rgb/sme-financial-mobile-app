import { encryptStaffMember, decryptStaffMember, ENCRYPTED_FIELDS } from '../src/utils/encryption';

// Regression coverage for a real gap this session's security audit found:
// StaffMember.bankName/accountNumber (payroll bank details) had no
// encrypt/decrypt pair at all, unlike every other entity in this file.

describe('ENCRYPTED_FIELDS.staff', () => {
    it('covers the payroll bank details and salary', () => {
        expect(ENCRYPTED_FIELDS.staff).toEqual(['bankName', 'accountNumber', 'salary']);
    });
});

describe('encryptStaffMember / decryptStaffMember', () => {
    const key = 'a'.repeat(32);

    it('encrypts bankName/accountNumber/salary and leaves other fields alone', () => {
        const staff = {
            id: 's1',
            name: 'Amara Okafor',
            role: 'Cashier',
            salary: 150000,
            salaryType: 'monthly' as const,
            startDate: '2026-01-01',
            status: 'active' as const,
            bankName: 'GTBank',
            accountNumber: '0123456789',
            createdAt: '2026-01-01T00:00:00.000Z',
        };

        const encrypted = encryptStaffMember(staff, key);

        expect(encrypted.bankName).toBeUndefined();
        expect(encrypted.accountNumber).toBeUndefined();
        expect(encrypted.salary).toBeUndefined();
        expect(typeof encrypted.bankName_encrypted).toBe('string');
        expect(typeof encrypted.accountNumber_encrypted).toBe('string');
        expect(typeof encrypted.salary_encrypted).toBe('string');
        // Unencrypted fields pass through untouched.
        expect(encrypted.name).toBe('Amara Okafor');
        expect(encrypted.role).toBe('Cashier');
        expect(encrypted.id).toBe('s1');
    });

    it('round-trips back to the original values', () => {
        const staff = {
            id: 's2',
            name: 'Chidi Eze',
            role: 'Manager',
            salary: 300000,
            salaryType: 'monthly' as const,
            startDate: '2026-02-01',
            status: 'active' as const,
            bankName: 'Access Bank',
            accountNumber: '9988776655',
            createdAt: '2026-02-01T00:00:00.000Z',
        };

        const encrypted = encryptStaffMember(staff, key);
        const decrypted = decryptStaffMember(encrypted as any, key);

        expect(decrypted.bankName).toBe('Access Bank');
        expect(decrypted.accountNumber).toBe('9988776655');
        expect(decrypted.salary).toBe(300000);
        expect(decrypted.name).toBe('Chidi Eze');
    });

    it('leaves optional bankName/accountNumber absent when the staff member never set them', () => {
        const staff = {
            id: 's3',
            name: 'No Bank Details',
            role: 'Staff',
            salary: 80000,
            salaryType: 'monthly' as const,
            startDate: '2026-03-01',
            status: 'active' as const,
            createdAt: '2026-03-01T00:00:00.000Z',
        };

        const encrypted = encryptStaffMember(staff, key);
        const decrypted = decryptStaffMember(encrypted as any, key);

        expect(decrypted.bankName).toBeUndefined();
        expect(decrypted.accountNumber).toBeUndefined();
        expect(decrypted.salary).toBe(80000);
    });

    it('decrypts a wrong key to leave fields undecrypted, not garbled', () => {
        const staff = {
            id: 's4', name: 'X', role: 'Staff', salary: 50000, salaryType: 'monthly' as const,
            startDate: '2026-01-01', status: 'active' as const, bankName: 'Zenith', accountNumber: '111',
            createdAt: '2026-01-01T00:00:00.000Z',
        };
        const encrypted = encryptStaffMember(staff, key);
        const decrypted = decryptStaffMember(encrypted as any, 'b'.repeat(32));

        expect(decrypted.bankName).toBeUndefined();
        expect(decrypted.bankName_encrypted).toBe(encrypted.bankName_encrypted);
    });
});
