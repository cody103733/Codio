// Builds Codio for Windows' interface into build/, which codio-web.js serves to Codio.exe.
//
//   pnpm install --frozen-lockfile && pnpm build
//
// Codio's shared core (../core, Rust as WebAssembly, the same file the Android and iPhone apps load) and the
// first-launch lock (../lock) are read from the rest of the repository at build time.

const fs = require('fs');
const path = require('path');
const webpack = require('webpack');
const HtmlWebpackPlugin = require('html-webpack-plugin');
const MiniCssExtractPlugin = require('mini-css-extract-plugin');
const CopyWebpackPlugin = require('copy-webpack-plugin');
const packageJson = require('./package.json');

const repo = path.resolve(__dirname, '..');
const lockFile = path.join(repo, 'lock', 'access-lock.json');
const accessLock = fs.existsSync(lockFile) ? JSON.parse(fs.readFileSync(lockFile, 'utf8')) : null;

module.exports = (env, argv) => ({
    mode: argv.mode,
    devtool: argv.mode === 'production' ? false : 'eval-source-map',
    entry: { main: './src/index.tsx' },
    output: {
        path: path.join(__dirname, 'build'),
        filename: 'scripts/[name].[contenthash:8].js',
        chunkFilename: 'scripts/[name].[contenthash:8].js',
        clean: true,
    },
    module: {
        rules: [
            {
                test: /\.(ts|tsx|js)$/,
                exclude: /node_modules/,
                use: { loader: 'ts-loader', options: { transpileOnly: true } },
            },
            {
                test: /\.less$/,
                use: [
                    MiniCssExtractPlugin.loader,
                    {
                        loader: 'css-loader',
                        options: {
                            esModule: false,
                            importLoaders: 1,
                            modules: { namedExport: false, localIdentName: '[local]-[hash:base64:5]' },
                        },
                    },
                    { loader: 'less-loader', options: { lessOptions: { math: 'always' } } },
                ],
            },
            {
                test: /\.(png|jpe?g|svg)$/,
                type: 'asset/resource',
                generator: { filename: 'images/[name][ext]' },
            },
        ],
    },
    resolve: {
        extensions: ['.tsx', '.ts', '.js', '.json', '.less'],
        alias: {
            codio: path.resolve(__dirname, 'src'),
            '@assets': path.resolve(__dirname, 'assets'),
            // The shared core, built by core/build.sh.
            'codio-core$': path.join(repo, 'android', 'assets', 'codio-core.js'),
        },
    },
    performance: { hints: false },
    plugins: [
        new webpack.DefinePlugin({
            'process.env.CODIO_VERSION': JSON.stringify(process.env.CODIO_VERSION || packageJson.version),
            'process.env.CODIO_TMDB_KEY': JSON.stringify(process.env.CODIO_TMDB_KEY || ''),
            'process.env.CODIO_ACCESS_LOCK': JSON.stringify(accessLock),
        }),
        new CopyWebpackPlugin({ patterns: [{ from: 'assets/favicons', to: 'favicons' }] }),
        new MiniCssExtractPlugin({ filename: 'styles/[name].[contenthash:8].css' }),
        new HtmlWebpackPlugin({ template: './src/index.html', inject: 'body', scriptLoading: 'blocking' }),
    ],
});
