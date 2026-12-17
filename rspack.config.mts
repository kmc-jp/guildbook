import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import { gzip } from 'node:zlib';

import { defineConfig } from '@rspack/cli';
import { rspack, type Compiler, type Configuration } from '@rspack/core';
import { TsCheckerRspackPlugin } from 'ts-checker-rspack-plugin';

const manifestFilename = 'assets-manifest.json';
const fontAwesomeRoot = path.join(import.meta.dirname, 'node_modules/@fortawesome/fontawesome-free');
const { version: fontAwesomeVersion } = JSON.parse(readFileSync(path.join(fontAwesomeRoot, 'package.json'), 'utf8'));
const iconDirectory = `icons/fontawesome-${fontAwesomeVersion}`;
const gzipAsset = promisify(gzip);
const { Compilation, sources } = rspack;

// Rack reads the entrypoint files in load order and adds the asset URL prefix.
class AssetManifestPlugin {
  apply(compiler: Compiler) {
    compiler.hooks.thisCompilation.tap('AssetManifestPlugin', compilation => {
      compilation.hooks.processAssets.tap({
        name: 'AssetManifestPlugin',
        stage: Compilation.PROCESS_ASSETS_STAGE_REPORT,
      }, () => {
        const files = Object.fromEntries(compilation.getAssets()
          .filter(({ name }) => !name.startsWith(`${iconDirectory}/`))
          .map(({ name, info }) => {
            const [filename] = name.split(/[?#]/, 1);
            const [source] = (info.sourceFilename ?? filename).split(/[?#]/, 1);
            return [path.basename(source), filename];
          }));
        const entrypoints = Object.fromEntries([...compilation.entrypoints].map(([name, entrypoint]) => {
          const files = entrypoint.getFiles();
          return [name, { assets: {
            js: files.filter(file => file.endsWith('.js')),
            css: files.filter(file => file.endsWith('.css')),
          } }];
        }));
        compilation.emitAsset(manifestFilename, new sources.RawSource(
          JSON.stringify({ ...files, iconDirectory, entrypoints }, null, 2),
        ));
      });
    });
  }
}

class GzipAssetsPlugin {
  apply(compiler: Compiler) {
    compiler.hooks.thisCompilation.tap('GzipAssetsPlugin', compilation => {
      compilation.hooks.processAssets.tapPromise({
        name: 'GzipAssetsPlugin',
        stage: Compilation.PROCESS_ASSETS_STAGE_OPTIMIZE_TRANSFER,
      }, async () => {
        const assets = compilation.getAssets().filter(({ name }) => /\.(js|css|html|json|ico|svg|eot|otf|ttf)$/.test(name));
        await Promise.all(assets.map(async ({ name, source }) => {
          const original = source.buffer();
          const compressed = await gzipAsset(original);
          if (compressed.length <= original.length * 0.8) {
            compilation.emitAsset(`${name}.gz`, new sources.RawSource(compressed));
          }
        }));
      });
    });
  }
}

export default defineConfig((_env, argv): Configuration => {
  const isProduction = argv.mode === 'production';
  const context = path.join(import.meta.dirname, 'javascript');
  const packs = readdirSync(path.join(context, 'packs')).filter(pack => !pack.startsWith('.'));
  const entry = Object.fromEntries(packs.map(pack => [
    path.basename(pack, path.extname(pack)),
    `./packs/${pack}`,
  ]));
  const publicPath = process.env.WEBPACK_DEV_SERVER_URL || '/assets/';

  return {
    context,
    entry,
    // Rack serves the page from a different origin than the dev server.
    lazyCompilation: false,
    output: {
      path: path.join(import.meta.dirname, 'public/assets'),
      publicPath,
      ...(isProduction ? { filename: '[name].[contenthash].js' } : {}),
    },
    module: {
      rules: [
        {
          test: /\.(svg|eot|ttf|woff2?)$/,
          type: 'asset/resource',
        },
        {
          test: /\.tsx?$/,
          loader: 'builtin:swc-loader',
          options: {
            detectSyntax: 'auto',
            jsc: {
              target: 'es2017',
            },
          },
        },
        {
          test: /\.css$/,
          type: 'css',
        },
      ],
    },
    resolve: {
      extensions: ['.ts', '.tsx', '.js'],
    },
    plugins: [
      new rspack.CopyRspackPlugin({
        patterns: [{
          context: path.join(fontAwesomeRoot, 'svgs/solid'),
          from: '*.svg',
          to: `${iconDirectory}/[name][ext]`,
        }],
      }),
      ...(isProduction ? [] : [new TsCheckerRspackPlugin({
        async: false,
        typescript: { configFile: path.join(import.meta.dirname, 'tsconfig.json') },
      })]),
      new AssetManifestPlugin(),
      ...(isProduction ? [new GzipAssetsPlugin()] : []),
    ],
    optimization: {
      splitChunks: {
        chunks: 'all',
      },
    },
    devtool: 'source-map',
    devServer: {
      static: {
        directory: path.join(import.meta.dirname, 'public'),
        publicPath,
      },
      devMiddleware: {
        writeToDisk: filename => path.basename(filename) === manifestFilename,
      },
      headers: {
        'Access-Control-Allow-Origin': '*',
      },
    },
  };
});
