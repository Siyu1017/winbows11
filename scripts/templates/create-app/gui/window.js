const style = document.createElement("style");
style.textContent = `
    * {
        box-sizing: border-box;
    }

    html,
    body {
        width: 100%;
        height: 100%;
        margin: 0;
    }

    body {
        font-family: Arial, sans-serif;
    }

    .app {
        width: 100%;
        height: 100%;
        display: flex;
        align-items: center;
        justify-content: center;
        padding: 24px;
    }

    .content {
        text-align: center;
    }

    .icon {
        width: 64px;
        height: 64px;
        margin-bottom: 16px;
    }

    h1 {
        margin: 0 0 8px;
        font-size: 24px;
    }

    p {
        margin: 0;
        opacity: 0.7;
    }
`;
document.head.append(style);

process.title = "{{APP_NAME}}";

const app = document.createElement("main");
const content = document.createElement("div");
const icon = document.createElement("img");
const title = document.createElement("h1");
const description = document.createElement("p");

app.className = "app";
content.className = "content";
icon.className = "icon";

icon.src = "./favicon.ico";
icon.alt = "";
title.textContent = "{{APP_NAME}}";
description.textContent = "Your Winbows application is ready.";

content.append(
    icon,
    title,
    description
);

app.append(content);
document.body.append(app);