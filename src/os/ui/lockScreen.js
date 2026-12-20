import { getCurrentUser } from "../users/userProfile.ts";
import i18n from "../i18n/i18n.ts";

const lockScreenContainer = document.createElement('div');
const lockScreen = document.createElement('div');
const lockScreenBackground = document.createElement('div');
const lockScreenMain = document.createElement('div');
const lockScreenSignin = document.createElement('div');
lockScreenContainer.className = 'lock-screen-container active';
lockScreen.className = 'lock-screen';
lockScreenBackground.className = 'lock-screen-background';
lockScreenMain.className = 'lock-screen-main';
lockScreenSignin.className = 'lock-screen-signin';
lockScreenContainer.appendChild(lockScreen);
lockScreen.appendChild(lockScreenBackground);
lockScreen.appendChild(lockScreenMain);
lockScreen.appendChild(lockScreenSignin);

// Clock on lock panel
const lockScreenTime = document.createElement('div');
const lockScreenDate = document.createElement('div');
lockScreenTime.className = 'lock-screen-time';
lockScreenDate.className = 'lock-screen-date';
lockScreenMain.appendChild(lockScreenTime);
lockScreenMain.appendChild(lockScreenDate);

// Signin panel
const lockScreenSigninAvatar = document.createElement('div');
const lockScreenSigninUsername = document.createElement('div');
const lockScreenSigninButton = document.createElement('button');
lockScreenSigninAvatar.className = 'lock-screen-signin-avatar';
lockScreenSigninUsername.className = 'lock-screen-signin-username';
lockScreenSigninButton.className = 'lock-screen-signin-button';
lockScreenSignin.appendChild(lockScreenSigninAvatar);
lockScreenSignin.appendChild(lockScreenSigninUsername);
lockScreenSignin.appendChild(lockScreenSigninButton);

lockScreenSigninUsername.textContent = getCurrentUser().displayName;

let init = true;
let clockTimer;
function updateClock() {
    clearTimeout(clockTimer);
    const now = new Date();
    const hours = now.getHours() % 12 || 12;
    const minutes = String(now.getMinutes()).padStart(2, '0');
    lockScreenTime.textContent = `${hours}:${minutes}`;
    lockScreenDate.textContent = now.toLocaleDateString(i18n.locale, {
        weekday: "long", month: "long", day: "numeric"
    });
    clockTimer = setTimeout(updateClock, 60_000 - now.getTime() % 60_000);
}

function updateLabels() {
    lockScreenSigninButton.textContent = i18n.t('lockscreen.signin');
    updateClock();
}
updateLabels();
i18n.onChange(updateLabels);

lockScreenMain.addEventListener('click', () => {
    lockScreen.classList.add('signin');
})

let initFn = () => { };
lockScreenSigninButton.addEventListener('click', () => {
    lockScreenContainer.classList.remove('active');
    lockScreen.classList.remove('signin');
    if (init == true) {
        init = false;
        initFn();
    }
})

function setInitFn(fn) {
    initFn = fn;
}

const lockScreenObj = {
    container: lockScreenContainer,
    avatar: lockScreenSigninAvatar,
    username: lockScreenSigninUsername,
    button: lockScreenSigninButton,
    background: lockScreenBackground,
    setInitFn
}

export default lockScreenObj;
