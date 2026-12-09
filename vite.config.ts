import { defineConfig } from "vite";

export default defineConfig({
	build: {
		rolldownOptions: {
			output: {
				codeSplitting: {
					groups: [
						{ name: "game-catalogs", test: /[\\/]src[\\/]data[\\/](components|research|resources)\.ts$/ },
						{ name: "three-core", test: /[\\/]three[\\/]build[\\/]three\.core\.js$/ },
						{ name: "three-renderer", test: /[\\/]three[\\/]build[\\/]three\.module\.js$/ },
					],
				},
			},
		},
	},
});
