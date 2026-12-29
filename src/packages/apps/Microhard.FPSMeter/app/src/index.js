import "./index.css";
import FPSMeter from "./fpsmeter.js"

const main = new FPSMeter({
    width: "300px",
    height: "150px",
    minLineDistance: 60,
    pointInterval: 5,
    textSize: 14,
    lineToFPSTextMinDistance: 14,
    fpsBaseUnitDistance: 25,
    colors: {
        fpsLine: "rgb(25,103,210)",
        /*
        fpsLineShadow: "rgb(26, 115, 232)",
        fpsText: "rgb(111, 106, 106)",
        fpsTextShadow: "rgb(255, 255, 255)",
        intervalLine: "rgb(221, 221, 221)",
        intervalText: "rgb(0, 0, 0)",
        intervalTextShadow: "rgb(255, 255, 255)"
        */
    }
})

document.documentElement.innerHTML = '';
document.documentElement.appendChild(main.canvas);

browserWindow.setMovable(main.canvas);
browserWindow.setSnappable(false);
Localization.onChange(() => { process.title = Localization.t('app.title'); });
