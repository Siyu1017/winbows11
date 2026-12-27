import express from "express";
import { fileURLToPath } from "url";
import path from "path";
import fs from "node:fs/promises";
import { PACKAGE_NAME_RE, isSystemPackage } from "./src/shared/packages/constants.js";
import { loadProjectConfig } from "./scripts/project-config.js";

export const app = express();
const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const candidatePackages = loadProjectConfig().candidateRoot;
const candidateStatic = express.static(candidatePackages, { fallthrough: false });

app.use(express.json());
// Development applications can be tested without publishing a new system catalog.
app.get('/packages/packages.json', async (_req, res, next) => {
    try {
        const official = JSON.parse(await fs.readFile(path.join(__dirname, 'public/packages/packages.json'), 'utf8'));
        let candidates;
        try { candidates = JSON.parse(await fs.readFile(path.join(candidatePackages, 'packages.json'), 'utf8')); }
        catch (error) { if (error.code === 'ENOENT') return res.json(official); throw error; }
        const entries = new Map(official.packages.map(entry => [entry.name, entry]));
        for (const entry of candidates.packages) {
            if (entry.packageType === 'application' && !isSystemPackage(entry.name)) entries.set(entry.name, entry);
        }
        res.json({ ...official, packages: [...entries.values()] });
    } catch (error) { next(error); }
});
app.use('/packages', async (req, res, next) => {
    let name;
    try { name = decodeURIComponent(req.path.split('/')[1] ?? ''); } catch { return next(); }
    if (!PACKAGE_NAME_RE.test(name) || isSystemPackage(name)) return next();
    try { await fs.access(path.join(candidatePackages, name, 'package.json')); }
    catch (error) { if (error.code === 'ENOENT') return next(); return next(error); }
    candidateStatic(req, res, next);
});
app.use(express.static(path.join(__dirname, 'public')), (req, res, next) => {
    res.status(404).sendFile(path.join(__dirname, "public", "404.html"));
})

if (process.argv[1] && path.resolve(process.argv[1]) === __filename) {
    app.listen(3000, function () {
        setTimeout(() => {
            console.log("Server is running at http://localhost:3000");
            console.log("Dev mode: http://localhost:3000/?dev&skip-installation");
        }, 1000);
    })
}
