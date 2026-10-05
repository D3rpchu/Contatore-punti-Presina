plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.android")
}

android {
    namespace = "it.presina.contapunti"
    compileSdk = 34

    defaultConfig {
        applicationId = "it.presina.contapunti"
        minSdk = 26
        targetSdk = 34
        versionCode = 1
        versionName = "1.0"
    }

    buildTypes {
        release {
            isMinifyEnabled = false
        }
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }
    kotlinOptions {
        jvmTarget = "17"
    }

    // L'interfaccia e' la cartella web/ del progetto: viene copiata cosi' com'e' dentro l'app.
    sourceSets {
        getByName("main") {
            assets.srcDirs("../../web")
        }
    }
}

dependencies {
    implementation("com.google.android.gms:play-services-nearby:19.3.0")
}
