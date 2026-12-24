import { getSettingsAccountActions } from "./settings-screen-utils";

describe("Settings screen account actions", () => {
  it("places sign out in the Settings account section", () => {
    expect(
      getSettingsAccountActions({
        canSignOut: true,
        hasPasswordAccount: true,
      }),
    ).toEqual([
      {
        key: "change-password",
        icon: "lock",
        label: "Change Password",
        description:
          "Update your email sign-in password. Solace also uses it for encryption after email sign-in.",
        destructive: false,
      },
      {
        key: "change-profile-picture",
        icon: "image",
        label: "Add Profile Picture",
        description: "Choose a photo for your profile.",
        destructive: false,
      },
      {
        key: "reset-preferences",
        icon: "rotate-ccw",
        label: "Reset Preferences",
        description: "Restore the shared defaults used on web and mobile.",
        destructive: true,
      },
      {
        key: "sign-out",
        icon: "log-out",
        label: "Sign Out",
        description: "End this session on this device.",
        destructive: true,
      },
      {
        key: "sign-out-elsewhere",
        icon: "smartphone",
        label: "Sign Out Everywhere Else",
        description: "End every other session, such as on a lost phone.",
        destructive: true,
      },
      {
        key: "delete-account",
        icon: "trash-2",
        label: "Delete Account",
        description: "Permanently delete your account, mailbox and calendar data.",
        destructive: true,
      },
    ]);
  });

  it("offers changing instead of adding once a profile picture shows", () => {
    expect(
      getSettingsAccountActions({
        canSignOut: true,
        hasPasswordAccount: true,
        hasProfilePicture: true,
      }).find((action) => action.key === "change-profile-picture"),
    ).toMatchObject({
      label: "Change Profile Picture",
      description: "Choose a new photo or remove the current one.",
    });
  });

  it("omits sign out when there is no authenticated user", () => {
    expect(
      getSettingsAccountActions({
        canSignOut: false,
        hasPasswordAccount: false,
      }).map((action) => action.key),
    ).toEqual(["reset-preferences"]);
  });

  it("keeps reset before sign out so destructive session exit is last", () => {
    expect(
      getSettingsAccountActions({
        canSignOut: true,
        hasPasswordAccount: true,
      }).map((action) => action.key),
    ).toEqual([
      "change-password",
      "change-profile-picture",
      "reset-preferences",
      "sign-out",
      "sign-out-elsewhere",
      "delete-account",
    ]);
  });

  it("only marks destructive account actions for native row styling", () => {
    expect(
      getSettingsAccountActions({
        canSignOut: true,
        hasPasswordAccount: true,
      }).map((action) => ({
        key: action.key,
        destructive: action.destructive,
      })),
    ).toEqual([
      { key: "change-password", destructive: false },
      { key: "change-profile-picture", destructive: false },
      { key: "reset-preferences", destructive: true },
      { key: "sign-out", destructive: true },
      { key: "sign-out-elsewhere", destructive: true },
      { key: "delete-account", destructive: true },
    ]);
  });
});
