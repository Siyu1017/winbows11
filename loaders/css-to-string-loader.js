import postcss from "postcss";
import cssnano from "cssnano";

export default function cssToStringLoader(source) {
    const callback = this.async();

    postcss([cssnano()]).process(source, { from: undefined }).then(result => {
        callback(null, `export default ${JSON.stringify(result.css)};`);
    }).catch(callback);
}