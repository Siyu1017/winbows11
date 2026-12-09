import { EventEmitter } from "../../../shared/utils";
import "./tabview.css";
import { UserData } from "../userData";

interface Tab {
    title: string;
    closable: boolean;
    id: string;
    tabItem: Element;
    tabTitle: Element;
    onSelect: () => void;
}

interface TabData {
    title?: string;
    closable?: boolean;
    id?: string;
    content: Element;
}

export class Tabview extends EventEmitter {
    readonly container: Element;

    private width: number;
    private height: number;
    private tabs: Record<string, Tab>;
    private order: string[];
    private selected: string | null;

    private readonly tabsContainer = document.createElement('div');
    private readonly tabsEl = document.createElement('div');
    private readonly slider = document.createElement('div');
    private readonly itemContainer = document.createElement('div');

    constructor(container: HTMLElement, options = {
        width: container.offsetWidth,
        height: 28
    }) {
        super();

        this.width = options?.width ?? container.offsetWidth;
        this.height = options?.height ?? 28;

        this.tabs = {};
        this.order = [];

        this.container = document.createElement('div');
        this.tabsContainer = document.createElement('div');
        this.tabsEl = document.createElement('div');
        this.slider = document.createElement('div');
        this.itemContainer = document.createElement('div');

        this.selected = null;
        this.tabsContainer.style.width = `${this.width}px`;
        this.tabsContainer.style.height = `${this.height}px`;
        this.tabsContainer.style.minHeight = `${this.height}px`;
        this.itemContainer.style.height = `calc(100% - ${this.height}px)`;

        this.container.className = 'devtool-tabview';
        this.tabsContainer.className = 'devtool-tabview-tabs-container';
        this.tabsEl.className = 'devtool-tabview-tabs';
        this.slider.className = 'devtool-tabview-slider';
        this.itemContainer.className = 'devtool-tabview-item-container';

        container.appendChild(this.container);
        this.container.appendChild(this.tabsContainer);
        this.tabsContainer.appendChild(this.tabsEl);
        this.tabsContainer.appendChild(this.slider);
        this.container.appendChild(this.itemContainer);

        this.tabsContainer.addEventListener("wheel", (e) => {
            e.preventDefault(); // prevent vertical scroll
            this.tabsContainer.scrollLeft += e.deltaY; // scroll horizontally instead
            this.updateTabsScroll();
        });

        this.tabsContainer.addEventListener('pointerup', (e) => {
            requestAnimationFrame(() => this.updateTabsScroll());
        })

        this.tabsContainer.addEventListener('scroll', (e) => {
            requestAnimationFrame(() => this.updateTabsScroll());
        })

        const observer = new ResizeObserver(() => {
            this.width = container.offsetWidth;
            this.tabsContainer.style.width = `${this.width}px`;
            this.updateTabsScroll();
        });
        observer.observe(container);
    }

    private updateTabsScroll() {
        const TOLERANCE = 10;
        const el = this.tabsContainer;
        if (el.scrollWidth > el.clientWidth) {
            if (el.scrollLeft <= TOLERANCE) {
                el.style.setProperty('--mask-left', '0%');
                el.style.setProperty('--mask-right', '90%');
            } else if (el.scrollLeft + TOLERANCE >= el.scrollWidth - el.clientWidth) {
                el.style.setProperty('--mask-left', '10%');
                el.style.setProperty('--mask-right', '100%');
            } else {
                el.style.setProperty('--mask-left', '10%');
                el.style.setProperty('--mask-right', '90%');
            }
        } else {
            el.style.setProperty('--mask-left', '0%');
            el.style.setProperty('--mask-right', '100%');
        }
    }

    add(tab: TabData) {
        const title = tab?.title ?? `Tab${Object.keys(this.tabs).length + 1}`;
        const closable = tab?.closable ?? false;
        const id = tab?.id ?? `tab-${Object.keys(this.tabs).length + 1}`;

        const tabItem = document.createElement('div');
        const tabTitle = document.createElement('div');
        const itemEl = document.createElement('div');

        tabItem.className = 'devtool-tabview-tab';
        tabTitle.className = 'devtool-tabview-tab-title';
        tabTitle.textContent = title;
        itemEl.className = 'devtool-tabview-item';

        tabItem.appendChild(tabTitle);
        this.tabsEl.appendChild(tabItem);
        itemEl.appendChild(tab.content);
        this.itemContainer.appendChild(itemEl);

        this.updateTabsScroll();

        const onSelect = () => {
            if (this.selected == id) return;

            this.itemContainer.querySelectorAll('.active').forEach(item => item.classList.remove('active'));
            this.tabsContainer.querySelectorAll('.selected').forEach(tab => tab.classList.remove('selected'));

            itemEl.classList.add('active');
            tabItem.classList.add('selected');

            this.selected = id;
            this._emit('select', id);

            const children = tabItem.parentNode?.children || [];
            const index = Array.prototype.indexOf.call(children, tabItem);
            let left = 0;
            for (let i = 0; i < index; i++) {
                const element = children[i];
                if (element instanceof HTMLElement) {
                    left += element.offsetWidth;
                }
            }
            this.slider.style.left = `${left}px`;
            this.slider.style.width = `${tabItem.offsetWidth}px`;

            UserData.save('tabview.last_clicked', id);
        }

        tabItem.addEventListener('click', onSelect);

        this.tabs[id] = {
            title,
            closable,
            id,
            tabItem,
            tabTitle,
            onSelect
        };
        this.order.push(id);
    }

    remove(tabId: string) {
        const tabIndex = this.order.indexOf(tabId);
        if (tabIndex != -1) {
            const tab = this.tabs[tabId];
            this.order.splice(tabIndex, 1);
            delete this.tabs[tabId];

            tab.tabItem.remove();
            if (this.selected == tabId) {
                this.itemContainer.innerHTML = '';
                this.selected = null;
            }
            this._emit('remove', tabId);

            if (this.order[tabIndex]) {
                this.select(this.order[tabIndex]);
            } else {
                this.select(this.order[0]);
            }
        }
    }

    select(tabId: string) {
        const tab = this.tabs[tabId];
        if (tab) {
            tab.onSelect();
        }
    }
}
