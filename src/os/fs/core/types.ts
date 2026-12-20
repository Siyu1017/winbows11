export type InodeType = "file" | "dir";

export type InodeTimestamps = Pick<GenericInode, "atime" | "mtime" | "ctime" | "btime">;

/** An internal optimistic precondition evaluated inside a filesystem transaction. */
export type FileVersionGuard = { path: string; inode: number; revision: number } | { path: string; missing: true };

export interface MigrationCreation {
    owner: string;
    parentOwner?: string;
    guards?: readonly FileVersionGuard[];
}

export interface GenericInode {
    id: number;
    type: InodeType;
    size: number;
    ctime: number;      // Change time ( metadata change )
    mtime: number;      // Modification time
    atime: number;      // Access time
    btime: number;      // Birth time
    links: number;      // number of hard links
    revision?: number; // monotonic within this inode, including metadata changes
    migration?: { owner: string; pristine: boolean };
}

export interface FileInode extends GenericInode {
    type: "file";
    size: number;
    blocks: number[];
}

export interface DirInode extends GenericInode {
    type: "dir";
    entries: Map<string, number>;   // name -> inodeId
}

export interface DirTable {
    [name: string]: number; // name -> inodeId
}

export type IParentData = {
    parentId: number;
    name: string;
}

export type IPathData = {
    parents: number[];
    parentId: number;
    inodeId: number;
    name: string;
}

export type IError = {
    code: string;
}
