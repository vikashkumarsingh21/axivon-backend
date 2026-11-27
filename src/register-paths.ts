import * as tsConfigPaths from "tsconfig-paths";

tsConfigPaths.register({
  baseUrl: __dirname,
  paths: {
    "@/*": ["*"],
  },
});
