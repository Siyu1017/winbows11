import path from "path";
import { mkdir, writeFile } from "node:fs/promises";
import webpack from "webpack";
import TerserPlugin from "terser-webpack-plugin";
import pkg from "./package.json" with { type: "json" };
import ForkTsCheckerWebpackPlugin from "fork-ts-checker-webpack-plugin";
import HtmlWebpackPlugin from "html-webpack-plugin";
import MiniCssExtractPlugin from "mini-css-extract-plugin";
import CssMinimizerPlugin from "css-minimizer-webpack-plugin";
import RemoveEmptyScriptsPlugin from "webpack-remove-empty-scripts";
import { readPublicKeys, trustFingerprints } from "./scripts/packages/signing-keys.js";

function privateKernelSourceMaps(directory) {
    return {
        apply(compiler) {
            const mapsByCompilation = new WeakMap();
            compiler.hooks.thisCompilation.tap("PrivateKernelSourceMaps", compilation => {
                compilation.hooks.afterProcessAssets.tap("PrivateKernelSourceMaps", () => {
                    const maps = compilation.getAssets().filter(asset => asset.name.endsWith(".js.map"));
                    mapsByCompilation.set(compilation, maps);
                    for (const asset of maps) compilation.deleteAsset(asset.name);
                });
            });
            compiler.hooks.afterEmit.tapPromise("PrivateKernelSourceMaps", async compilation => {
                if (compilation.errors.length) return;
                const maps = mapsByCompilation.get(compilation);
                if (!maps?.length) throw new Error("No private kernel source maps were generated");
                await mkdir(directory, { recursive: true });
                await Promise.all(maps.map(asset => writeFile(path.join(directory, path.basename(asset.name)), asset.source.buffer())));
            });
        }
    };
}

export default (env = {}, argv = {}) => {
    const mode = argv.mode == "production" ? "production" : "development";
    const production = mode === "production";
    const BUILD_ID = env.BUILD_ID;
    const publicDir = env.PUBLIC_DIR ?? path.resolve("public");
    const catalogIdentity = env.CATALOG_IDENTITY ?? {};
    const publicKeys = readPublicKeys();
    const fingerprints = trustFingerprints(publicKeys);
    const sourceMapDir = production && env.PRIVATE_SOURCE_MAPS;
    const SITE_URL = "https://winbows11-beta.vercel.app";
    const scriptFilename = production
        ? "assets/scripts/[name].[contenthash:8].js"
        : "assets/scripts/[name].js";
    const styleFilename = production
        ? "assets/styles/[name].[contenthash:8].css"
        : "assets/styles/[name].css";
    if (!BUILD_ID) throw new Error("BUILD_ID is required");
    const definitions = {
        __BUILD_ID__: JSON.stringify(BUILD_ID),
        __CATALOG_RELEASE_SEQUENCE__: JSON.stringify(catalogIdentity.catalog_release_sequence ?? null),
        __CATALOG_FINGERPRINT__: JSON.stringify(catalogIdentity.catalog_fingerprint ?? null),
        __CATALOG_SHA256__: JSON.stringify(catalogIdentity.catalog_sha256 ?? null),
        __WINBOWS_SYSTEM_KEY_FINGERPRINT__: JSON.stringify(fingerprints.systemKeyFingerprint),
        __WINBOWS_CATALOG_KEY_FINGERPRINT__: JSON.stringify(fingerprints.catalogKeyFingerprint),
        __VERSION__: JSON.stringify(pkg.version),
        __MODE__: JSON.stringify(mode)
    };

    return [{
        name: "kernel",
        entry: "./src/os/startup/boot.js",
        ...(sourceMapDir && { devtool: false }),
        output: {
            path: path.join(publicDir, "assets/scripts"),
            filename: "kernel.js"
        },
        experiments: {
            topLevelAwait: true
        },
        module: {
            rules: [
                {
                    // The kernel can boot from ROM while offline.
                    test: /[\\/]icons[\\/]generated[\\/]system-icons\.png$/,
                    type: "asset/inline"
                },
                {
                    test: /\.ts$/,
                    use: sourceMapDir ? {
                        loader: "ts-loader",
                        options: { compilerOptions: { sourceMap: true } }
                    } : "ts-loader",
                    exclude: /node_modules/
                },
                {
                    test: /\.css$/,
                    oneOf: [
                        {
                            resourceQuery: /raw/,
                            use: [
                                path.resolve("./loaders/css-to-string-loader.js")
                            ]
                        },
                        {
                            use: ["style-loader", "css-loader"]
                        }
                    ]
                }
            ]
        },
        resolve: {
            extensions: [".ts", ".js"],
            fullySpecified: false
        },
        optimization: {
            minimize: true,
            minimizer: [
                new TerserPlugin({
                    extractComments: false
                })
            ]
        },
        plugins: [
            new ForkTsCheckerWebpackPlugin(),
            new webpack.DefinePlugin(definitions),
            new webpack.BannerPlugin({
                banner: `/*!
 * Winbows11 - ${BUILD_ID}
 * Copyright (c) Microhard ${new Date().getFullYear()}
 * Github : Siyu1017/winbows11
 */;`,
                raw: true
            }),
            ...(sourceMapDir ? [
                new webpack.SourceMapDevToolPlugin({ filename: "[file].map", append: false, noSources: true }),
                privateKernelSourceMaps(sourceMapDir)
            ] : [])
        ]
    }, {
        name: "pages",
        entry: {
            index: [
                "./src/pages/index.css",
                "./src/pages/index.js"
            ],
            install: [
                "./src/pages/install.js",
                "./src/pages/install.css"
            ]
        },
        output: {
            path: publicDir,
            filename: scriptFilename
        },
        module: {
            rules: [
                {
                    test: /\.ts$/,
                    use: "ts-loader",
                    exclude: /node_modules/
                },
                {
                    test: /\.css$/,
                    use: [
                        MiniCssExtractPlugin.loader,
                        "css-loader"
                    ]
                }
            ]
        },
        resolve: {
            extensions: [".ts", ".js"],
            fullySpecified: false
        },
        experiments: {
            topLevelAwait: true
        },
        optimization: {
            minimize: true,
            minimizer: [
                "...",
                new CssMinimizerPlugin()
            ]
        },
        plugins: [
            new RemoveEmptyScriptsPlugin(),
            new MiniCssExtractPlugin({
                filename: styleFilename
            }),
            new webpack.DefinePlugin(definitions),
            new HtmlWebpackPlugin({
                template: "./src/pages/index.html",
                filename: "index.html",
                chunks: ["index"],
                inject: "head",
                templateParameters: {
                    site: {
                        title: "Winbows11",
                        description: "Winbows11 is a Windows 11-inspired web desktop with apps, a virtual filesystem, terminal, process management, and a browser-based application runtime.",
                        image: `${SITE_URL}/assets/images/banner.png`,
                        url: SITE_URL
                    }
                },
                minify: {
                    collapseWhitespace: true,
                    removeComments: true,
                    removeRedundantAttributes: true,
                    removeScriptTypeAttributes: true,
                    removeStyleLinkTypeAttributes: true,
                    useShortDoctype: true,
                    minifyCSS: true,
                    minifyJS: true
                }
            }),
            new HtmlWebpackPlugin({
                template: "./src/pages/install.html",
                filename: "install.html",
                chunks: ["install"],
                inject: "head",
                templateParameters: {
                    site: {
                        title: "Install Winbows11",
                        description: "Install Winbows11.",
                        image: `${SITE_URL}/assets/images/banner.png`,
                        url: `${SITE_URL}/install.html`
                    }
                },
                minify: {
                    collapseWhitespace: true,
                    removeComments: true,
                    removeRedundantAttributes: true,
                    removeScriptTypeAttributes: true,
                    removeStyleLinkTypeAttributes: true,
                    useShortDoctype: true,
                    minifyCSS: true,
                    minifyJS: true
                }
            })
        ]
    }
    ];
}
