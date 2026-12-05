import java.util.Properties

plugins {
    id("com.android.application")
    // START: FlutterFire Configuration
    id("com.google.gms.google-services")
    // END: FlutterFire Configuration
    id("kotlin-android")
    // The Flutter Gradle Plugin must be applied after the Android and Kotlin Gradle plugins.
    id("dev.flutter.flutter-gradle-plugin")
}

val keystoreProperties = Properties().apply {
    val propertiesFile = rootProject.file("key.properties")
    if (propertiesFile.exists()) propertiesFile.inputStream().use(::load)
}

fun signingValue(propertyName: String, environmentName: String): String? =
    keystoreProperties.getProperty(propertyName) ?: System.getenv(environmentName)

android {
    namespace = "com.leaguehub.league_hub"
    compileSdk = flutter.compileSdkVersion
    ndkVersion = flutter.ndkVersion

    compileOptions {
        isCoreLibraryDesugaringEnabled = true
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }

    kotlinOptions {
        jvmTarget = JavaVersion.VERSION_17.toString()
    }

    defaultConfig {
        applicationId = "com.leaguehub.league_hub"
        minSdk = flutter.minSdkVersion
        targetSdk = flutter.targetSdkVersion
        versionCode = flutter.versionCode
        versionName = flutter.versionName
        manifestPlaceholders["appDisplayName"] = "League Hub"
        manifestPlaceholders["appLinkHost"] = "leaguehub.ca"
    }

    flavorDimensions += "portal"
    productFlavors {
        create("leaguehub") {
            dimension = "portal"
        }
        create("hsl") {
            dimension = "portal"
            applicationIdSuffix = ".hsl"
            manifestPlaceholders["appDisplayName"] = "HSL Portal"
            manifestPlaceholders["appLinkHost"] = "hsl.leaguehub.ca"
        }
        create("fsl") {
            dimension = "portal"
            applicationIdSuffix = ".fsl"
            manifestPlaceholders["appDisplayName"] = "FSL Portal"
            manifestPlaceholders["appLinkHost"] = "fsl.leaguehub.ca"
        }
    }

    signingConfigs {
        create("release") {
            keyAlias = signingValue("keyAlias", "LEAGUE_HUB_ANDROID_KEY_ALIAS")
            keyPassword = signingValue("keyPassword", "LEAGUE_HUB_ANDROID_KEY_PASSWORD")
            storeFile = signingValue(
                "storeFile",
                "LEAGUE_HUB_ANDROID_STORE_FILE",
            )?.let(::file)
            storePassword = signingValue(
                "storePassword",
                "LEAGUE_HUB_ANDROID_STORE_PASSWORD",
            )
        }
    }

    buildTypes {
        release {
            signingConfig = signingConfigs.getByName("release")
        }
    }
}

flutter {
    source = "../.."
}

dependencies {
    coreLibraryDesugaring("com.android.tools:desugar_jdk_libs:2.1.5")
    implementation("com.google.android.play:app-update:2.1.0")
    implementation("com.google.android.play:app-update-ktx:2.1.0")
}
