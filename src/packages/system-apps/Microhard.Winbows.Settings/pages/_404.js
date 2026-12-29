module.exports = function main() {
    var el = document.createElement('div');
    el.textContent = Localization.t('app.notFound');
    return el;
}
