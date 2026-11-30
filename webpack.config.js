const CopyWebpackPlugin = require("copy-webpack-plugin");
const HtmlWebpackPlugin = require("html-webpack-plugin");
const path = require("path");
const packageJson = require("./package.json");

// bundles that are injected into web pages or referenced by fixed name from the manifest
const fixedBundleNames = {
  hbbtv_polyfill: "hbbtv_polyfill.js",
  hbbtv_polyfill_core: "hbbtv_polyfill_core.js",
  dashjs: "dashjs.js",
  content_script: "content_script.js",
  in_page_extensions: "in-page-extensions.js",
  early_polyfill: "early-polyfill.js",
  plugin_extensions: "plugin-extensions.js",
};

module.exports = {
  mode: process.env.NODE_ENV || "development",
  // MV3 extension pages forbid eval, which webpack's default development devtool relies on
  devtool: "cheap-source-map",
  entry: {
    // standalone polyfill including dash.js; the extension injects the core and dash.js as separate files
    hbbtv_polyfill: path.join(__dirname, "src", "js", "hbbtv-polyfill", "standalone.js"),
    hbbtv_polyfill_core: path.join(__dirname, "src", "js", "hbbtv-polyfill", "core.js"),
    dashjs: path.join(__dirname, "src", "js", "dashjs-global.js"),
    popup: path.join(__dirname, "src", "js", "popup.js"),
    options: path.join(__dirname, "src", "js", "options.js"),
    background: path.join(__dirname, "src", "js", "background.js"),
    content_script: path.join(__dirname, "src", "js", "content_script.js"),
    in_page_extensions: path.join(__dirname, "src", "js", "in-page-extensions", "entry.js"),
    early_polyfill: path.join(__dirname, "src", "js", "early-polyfill.js"),
    plugin_extensions: path.join(__dirname, "src", "js", "plugin-extensions", "index.js"),
  },
  output: {
    path: path.join(__dirname, "build"),
    clean: true,
    filename: (pathData) => fixedBundleNames[pathData.chunk.name] || "[name].bundle.js",
  },
  module: {
    rules: [
      {
        test: /\.css$/,
        use: ["style-loader", "css-loader"],
        exclude: /node_modules/,
      },
      {
        test: /\.(jpg|jpeg|png|gif|eot|otf|svg|ttf|woff|woff2)$/,
        type: "asset/resource",
        generator: { filename: "[name][ext]" },
        exclude: /node_modules/,
      },
      {
        test: /\.html$/,
        loader: "html-loader",
        exclude: /node_modules/,
      },
      {
        test: /\.scss$/,
        use: ["style-loader", "css-loader", "sass-loader"],
      },
    ],
  },
  plugins: [
    new CopyWebpackPlugin({
      patterns: [
        { from: "src/img" },
        { from: "src/css", globOptions: { ignore: ["**/*.scss"] } },
        { from: "src/rules", to: "rules" },
        {
          from: "src/manifest.json",
          // npm >= 7 no longer exposes npm_package_description, so read package.json directly
          transform: (content) => Buffer.from(JSON.stringify({
            description: packageJson.description,
            version: packageJson.version,
            ...JSON.parse(content.toString()),
          }, null, 2)),
        },
      ],
    }),
    new HtmlWebpackPlugin({
      template: path.join(__dirname, "src", "popup.html"),
      filename: "popup.html",
      chunks: ["popup"],
    }),
    new HtmlWebpackPlugin({
      template: path.join(__dirname, "src", "plugin.html"),
      filename: "plugin.html",
      chunks: ["plugin_extensions"],
    }),
    new HtmlWebpackPlugin({
      template: path.join(__dirname, "src", "options.html"),
      filename: "options.html",
      chunks: ["options"],
    }),
  ],
};
