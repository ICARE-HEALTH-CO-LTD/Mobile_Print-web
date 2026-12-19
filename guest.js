// Pure validator for part-time pharmacist QR login.
const PAYROLL_RE = /^[0-9]{9}$/;

export function validPayroll(s) {
  return typeof s === 'string' && PAYROLL_RE.test(s);
}
