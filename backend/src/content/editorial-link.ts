export function isEditorialLink(value: string) {
  if (/[\s\\\u0000-\u001f\u007f]/.test(value)) return false;
  if (/^\/(?!\/)/.test(value) || /^#[a-z][a-z0-9-]*$/.test(value)) return true;
  if (/^tel:\+?[\d()-]+$/.test(value) || /^mailto:[^@?<>]+@[^@?<>]+$/.test(value)) return true;
  try {
    const url = new URL(value);
    return url.protocol === "https:" && !!url.hostname && !url.username && !url.password;
  } catch {
    return false;
  }
}
