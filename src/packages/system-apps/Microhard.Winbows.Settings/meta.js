const { sidebarItems } = await requireAsync('./sidebarItems.js');

module.exports = {
    ...Object.fromEntries(Object.values(sidebarItems).map(item => [item.path, item.title])),
    '/personalization/background': 'page.background',
    '/personalization/taskbar': 'page.taskbar',
    '/personalization/themes': 'page.themes'
};
