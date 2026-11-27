function getSecureRandomInt(min: number, max: number): number {
  const range = max - min;
  if (range <= 0) return min;

  if (
    typeof globalThis !== "undefined" &&
    globalThis.crypto &&
    typeof globalThis.crypto.getRandomValues === "function"
  ) {
    const array = new Uint32Array(1);
    globalThis.crypto.getRandomValues(array);
    return min + (array[0] % range);
  }

  return min + Math.floor(Math.random() * range);
}

export function generateStrongPassword(length = 14): string {
  const uppers = "ABCDEFGHJKLMNPQRSTUVWXYZ";
  const lowers = "abcdefghijkmnpqrstuvwxyz";
  const numbers = "23456789";
  const symbols = "!@#$%^&*()_+-=";

  const allChars = uppers + lowers + numbers + symbols;

  const required = [
    uppers[getSecureRandomInt(0, uppers.length)],
    uppers[getSecureRandomInt(0, uppers.length)],
    lowers[getSecureRandomInt(0, lowers.length)],
    lowers[getSecureRandomInt(0, lowers.length)],
    numbers[getSecureRandomInt(0, numbers.length)],
    numbers[getSecureRandomInt(0, numbers.length)],
    symbols[getSecureRandomInt(0, symbols.length)],
    symbols[getSecureRandomInt(0, symbols.length)],
  ];

  const remainingLength = Math.max(0, length - required.length);
  const remaining: string[] = [];
  for (let i = 0; i < remainingLength; i++) {
    remaining.push(allChars[getSecureRandomInt(0, allChars.length)]);
  }

  const combined = [...required, ...remaining];
  for (let i = combined.length - 1; i > 0; i--) {
    const j = getSecureRandomInt(0, i + 1);
    [combined[i], combined[j]] = [combined[j], combined[i]];
  }

  return combined.join("");
}

export interface PasswordValidationResult {
  isValid: boolean;
  score: number;
  errors: string[];
}

export function validatePasswordStrength(password: string): PasswordValidationResult {
  const errors: string[] = [];
  let score = 0;

  if (!password || password.length < 10) {
    errors.push("Password must be at least 10 characters long.");
  } else {
    score += 1;
  }

  if (!/[A-Z]/.test(password)) {
    errors.push("Must contain at least one uppercase letter (A-Z).");
  } else {
    score += 1;
  }

  if (!/[a-z]/.test(password)) {
    errors.push("Must contain at least one lowercase letter (a-z).");
  } else {
    score += 1;
  }

  if (!/[0-9]/.test(password)) {
    errors.push("Must contain at least one digit (0-9).");
  } else {
    score += 1;
  }

  if (!/[^A-Za-z0-9]/.test(password)) {
    errors.push("Must contain at least one special character (!@#$%^&* etc.).");
  } else {
    score += 1;
  }

  return {
    isValid: errors.length === 0,
    score,
    errors,
  };
}
