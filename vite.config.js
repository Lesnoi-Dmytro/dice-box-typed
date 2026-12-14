import path from 'path'
import { defineConfig } from 'vite'

export default defineConfig({
	base: process.env.NODE_ENV === 'production' ? './' : './src',
	worker: {
		rolldownOptions: {
			// only required by the Node.js branch of the Emscripten generated Ammo loader, never in the browser
			external: ['fs', 'path'],
		},
	},
	build: {
		lib: {
			entry: path.resolve(import.meta.dirname, 'src/index.ts'),
			name: 'dice-box',
			formats: ['es'],
			fileName: () => 'dice-box.es.js',
		},
		rolldownOptions: {
			preserveEntrySignatures: 'allow-extension',
			input: {
				main: path.resolve(import.meta.dirname, 'src/index.ts')
			},
			output: {
				chunkFileNames: (chunkInfo) => `${chunkInfo.name}.js`,
				// the consuming app minifies the library code; only the inlined workers are minified here
				// (they are embedded as strings, which the app's bundler can't minify)
				minify: false,
			},
		},
	},
})
