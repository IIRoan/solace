// Install native WebCrypto before Expo Router loads any route; require keeps evaluation order without ESM hoisting.
/* eslint-disable @typescript-eslint/no-require-imports */
require("@workspace/native-core/lib/install-native-crypto");
require("@workspace/native-core/lib/push-notification-handler").registerForegroundPushNotificationHandler();
require("@workspace/native-core/lib/keychain-install").prepareKeychain();
require("@workspace/native-core/lib/boot-heal").healAuthStorageAtBoot();
require("expo-router/entry");
