import "./index.css";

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

content.append(icon, title, description);
app.append(content);
document.body.append(app);
