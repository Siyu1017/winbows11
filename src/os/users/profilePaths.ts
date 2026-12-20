/** The migration accepts canonical volume paths only, before normalizing any joins. */
export function isCanonicalVolumePath(value: unknown): value is string {
    if (typeof value !== 'string' || !/^[A-Z]:\//.test(value)) return false;
    if (value.length === 3) return true;
    return value.slice(3).split('/').every(part => part && part !== '.' && part !== '..' && !/[\\<>:"|?*\u0000-\u001f]/.test(part));
}

export function withinProfilePath(root: string, value: unknown): value is string {
    return isCanonicalVolumePath(value) && (value === root || value.startsWith(root.endsWith('/') ? root : `${root}/`));
}
