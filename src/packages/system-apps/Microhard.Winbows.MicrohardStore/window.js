process.title = "Microhard Store";

const style = document.createElement('style');
style.textContent = await fs.readFile('./window.css', 'utf-8');
document.head.appendChild(style);

let theme = System.theme.get();
browserWindow.setTheme(theme);
if (theme == 'dark') {
    document.documentElement.classList.add('winui-dark');
    document.documentElement.style = `background: rgb(36 36 36 / 90%);-webkit-backdrop-filter: blur(240px) saturate(2);backdrop-filter: blur(240px) saturate(2);`
} else {
    document.documentElement.classList.remove('winui-dark');
    document.documentElement.style = `background: rgb(249 249 249 / 94%);-webkit-backdrop-filter: blur(120px) saturate(2);backdrop-filter: blur(120px) saturate(2);`;
}

System.theme.onChange(theme => {
    browserWindow.setTheme(theme);
    if (theme == 'dark') {
        document.documentElement.classList.add('winui-dark');
    } else {
        document.documentElement.classList.remove('winui-dark');
    }
})

function formatDate(date) {
    const yyyy = date.getFullYear();
    const mm = String(date.getMonth() + 1).padStart(2, '0'); // Months are 0-indexed
    const dd = String(date.getDate()).padStart(2, '0');

    const yyyymmdd = `${yyyy}/${mm}/${dd}`;
    return yyyymmdd;
}

let packageItems = [];

class InstalledPackageItem {
    constructor(data) {
        this.packageData = data;
        this.container = document.createElement('div');
        this.packageIconEl = document.createElement('div');
        this.packageInfoEl = document.createElement('div');
        this.packageNameEl = document.createElement('div');
        this.packageDataEl = document.createElement('div');
        this.packageSizeEl = document.createElement('div');

        this.container.className = 'package-item';
        this.packageIconEl.className = 'package-item-icon';
        this.packageInfoEl.className = 'package-item-info';
        this.packageNameEl.className = 'package-item-info-name';
        this.packageDataEl.className = 'package-item-info-data';
        this.packageSizeEl.className = 'package-item-size';

        this.packageNameEl.textContent = this.packageData.displayName || this.packageData.name;
        this.packageDataEl.textContent = `${this.packageData.version} | ${formatDate(new Date(this.packageData.installedAt))}`;
        this.packageSizeEl.textContent = 'Unknown';

        this.container.append(this.packageIconEl, this.packageInfoEl, this.packageSizeEl);
        this.packageInfoEl.append(this.packageNameEl, this.packageDataEl);

        packageItems.push(this);
    }
}

const stageNames = {
    metadata: 'Reading package metadata',
    download: 'Downloading',
    verify: 'Verifying',
    extract: 'Extracting',
    write: 'Installing',
    commit: 'Finalizing',
    complete: 'Installed'
};

class AvailablePackageItem {
    constructor(data) {
        this.packageData = data;
        this.container = document.createElement('div');
        this.packageIconEl = document.createElement('div');
        this.packageInfoEl = document.createElement('div');
        this.packageNameEl = document.createElement('div');
        this.packageDataEl = document.createElement('div');
        this.packageInstallButton = document.createElement('button');

        this.container.className = 'package-item';
        this.packageIconEl.className = 'package-item-icon';
        this.packageInfoEl.className = 'package-item-info';
        this.packageNameEl.className = 'package-item-info-name';
        this.packageDataEl.className = 'package-item-info-data';
        this.packageInstallButton.className = 'package-item-button';

        this.packageNameEl.textContent = this.packageData.name;
        this.packageDataEl.textContent = `${this.packageData.version}`;
        this.packageInstallButton.textContent = `Install`;

        this.packageInstallButton.addEventListener('click', () => {
            this.packageInstallButton.disabled = true;
            PackageManager.install(this.packageData.url, progress => {
                this.packageInstallButton.textContent = stageNames[progress.stage] ?? 'Preparing';
            }).then(async () => {
                ApplicationCatalog.refresh();
                const targetDir = (this.packageData.name.startsWith('Microhard.Winbows.') ? 'C:/Winbows/SystemApps/' : 'C:/ProgramData/Packages/') + this.packageData.name;
                const manifest = await fs.readFile(path.join(targetDir, 'manifest.json'), 'utf-8').then(JSON.parse);
                System.Link.create(`C:/User/Desktop/${this.packageData.name}.link`, {
                    command: path.join(targetDir, manifest.entry),
                    name: manifest.displayName || manifest.name,
                    icon: {
                        path: path.join(targetDir, manifest.icon),
                        index: 0
                    }
                });
            })
        })

        this.container.append(this.packageIconEl, this.packageInfoEl, this.packageInstallButton);
        this.packageInfoEl.append(this.packageNameEl, this.packageDataEl);
    }
}

document.documentElement.classList.add('winui', 'winui-no-background');

const intalledPackageList = document.createElement('div');
intalledPackageList.className = 'package-list';
document.body.appendChild(intalledPackageList);

const intalled = document.createElement('div');
intalled.textContent = 'Installed Packages';
intalled.style = 'font-weight:bold;font-size:1.5rem;margin-bottom:1rem;'
intalledPackageList.appendChild(intalled);

const installedPackages = await PackageManager.list();
for (const package of installedPackages) {
    const item = new InstalledPackageItem(package);
    intalledPackageList.appendChild(item.container);
}

const availablePackageList = document.createElement('div');
availablePackageList.className = 'package-list';
document.body.appendChild(availablePackageList);

const available = document.createElement('div');
available.textContent = 'Available Packages';
available.style = 'font-weight:bold;font-size:1.5rem;margin-bottom:1rem;';
availablePackageList.appendChild(available);

const loading = document.createElement('div');
loading.textContent = 'Loading package index...';
availablePackageList.appendChild(loading);

fetch('/packages/packages.json', { cache: 'no-store' }).then(res => res.json()).then(index => {
    for (const package of index.packages) {
        if (!packageItems.find(item => item.packageData.name === package.name)) {
            const item = new AvailablePackageItem(package);
            availablePackageList.appendChild(item.container);
        }
    }
    loading.remove();
}).catch(err => {
    loading.textContent = `Failed to loading package index: ${err instanceof Error ? err.message : String(err)}`;
})
