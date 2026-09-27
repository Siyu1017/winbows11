import ModuleManager from "../../moduleManager.js";
import { decodeLink, encodeLink, isLink, type LinkData } from "./format";

export class Link {
    static async create(path: string, data: LinkData) {
        const encoded = encodeLink(data);
        const fs = ModuleManager.get('fs');
        await fs.writeFile(path, encoded);
    }

    static async open(path: string): Promise<LinkData> {
        const fs = ModuleManager.get('fs');
        const data = await fs.readFile(path);
        return decodeLink(data);
    }

    static async isLink(path: string): Promise<boolean> {
        const fs = ModuleManager.get('fs');
        const data = await fs.readFile(path);
        return isLink(data);
    }
}
