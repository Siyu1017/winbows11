type FileURLFileSystem = {
    readFile(path: string): Promise<Uint8Array>;
};

/** Stateless browser conversion kept outside VFS, FS, and NodeFS. */
export async function createFileURL(fs: FileURLFileSystem, path: string, type = ''): Promise<string> {
    const bytes = await fs.readFile(path);
    const copy = new Uint8Array(bytes.byteLength);
    copy.set(bytes);
    return URL.createObjectURL(new Blob([copy.buffer], { type }));
}
