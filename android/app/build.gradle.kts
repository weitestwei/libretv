import org.gradle.api.tasks.testing.Test
import java.net.URI

plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.android")
}

val distribution = providers.gradleProperty("distribution").orElse("legacy").get()
val distributionApplicationId = when (distribution) {
    "legacy" -> "com.libretv.mobile"
    "github" -> "io.github.weitestwei.libretv"
    else -> throw GradleException("distribution must be legacy or github")
}
val githubUpdateUrl = "https://weitestwei.github.io/libretv/latest.json"

android {
    namespace = "com.libretv.mobile"
    compileSdk = 36

    defaultConfig {
        applicationId = distributionApplicationId
        manifestPlaceholders["appName"] = if (distribution == "github") "@string/app_name_github" else "@string/app_name"
        minSdk = 24
        targetSdk = 36
        versionCode = 22
        versionName = "0.6.10"
        // Fixed at build time; no WebView/API parameter can choose the native update source.
        val configuredUpdateUrl = (providers.gradleProperty("updateUrl").orNull
            ?: System.getenv("LIBRETV_UPDATE_URL") ?: "").trim()
        val updateUrl = if (distribution == "github") {
            require(configuredUpdateUrl.isEmpty() || configuredUpdateUrl == githubUpdateUrl) {
                "The github distribution requires the fixed GitHub update URL"
            }
            githubUpdateUrl
        } else configuredUpdateUrl
        if (updateUrl.isNotEmpty()) {
            val parsedUpdateUrl = try { URI(updateUrl) } catch (_: Exception) {
                throw GradleException("LIBRETV_UPDATE_URL / updateUrl must be a valid HTTPS URL")
            }
            require(updateUrl.length <= 8192 && parsedUpdateUrl.scheme.equals("https", ignoreCase = true) &&
                !parsedUpdateUrl.host.isNullOrBlank() && parsedUpdateUrl.rawUserInfo == null &&
                parsedUpdateUrl.rawFragment == null) {
                "LIBRETV_UPDATE_URL / updateUrl must be HTTPS without credentials or a fragment"
            }
        }
        val updateUrlLiteral = updateUrl.replace("\\", "\\\\").replace("\"", "\\\"")
        buildConfigField("String", "UPDATE_URL", "\"$updateUrlLiteral\"")
    }

    signingConfigs {
        // Formal releases receive credentials from the build environment.
        // Debug/test builds continue to use the Android debug key.
        create("release") {
            val storeFilePath = providers.gradleProperty("releaseStoreFile").orNull
                ?: System.getenv("LIBRETV_RELEASE_STORE_FILE")
            val storePasswordValue = providers.gradleProperty("releaseStorePassword").orNull
                ?: System.getenv("LIBRETV_RELEASE_STORE_PASSWORD")
            val keyAliasValue = providers.gradleProperty("releaseKeyAlias").orNull
                ?: System.getenv("LIBRETV_RELEASE_KEY_ALIAS")
            val keyPasswordValue = providers.gradleProperty("releaseKeyPassword").orNull
                ?: System.getenv("LIBRETV_RELEASE_KEY_PASSWORD")
            if (!storeFilePath.isNullOrBlank()) storeFile = file(storeFilePath)
            if (!storePasswordValue.isNullOrBlank()) storePassword = storePasswordValue
            if (!keyAliasValue.isNullOrBlank()) keyAlias = keyAliasValue
            if (!keyPasswordValue.isNullOrBlank()) keyPassword = keyPasswordValue
        }
    }

    val releaseSigningConfigured = listOf(
        providers.gradleProperty("releaseStoreFile").orNull ?: System.getenv("LIBRETV_RELEASE_STORE_FILE"),
        providers.gradleProperty("releaseStorePassword").orNull ?: System.getenv("LIBRETV_RELEASE_STORE_PASSWORD"),
        providers.gradleProperty("releaseKeyAlias").orNull ?: System.getenv("LIBRETV_RELEASE_KEY_ALIAS"),
        providers.gradleProperty("releaseKeyPassword").orNull ?: System.getenv("LIBRETV_RELEASE_KEY_PASSWORD")
    ).all { !it.isNullOrBlank() }
    gradle.taskGraph.whenReady {
        if (!releaseSigningConfigured && allTasks.any { it.name.contains("Release", ignoreCase = true) }) {
            throw GradleException(
                "Formal release signing is not configured. Set LIBRETV_RELEASE_STORE_FILE, " +
                    "LIBRETV_RELEASE_STORE_PASSWORD, LIBRETV_RELEASE_KEY_ALIAS and " +
                    "LIBRETV_RELEASE_KEY_PASSWORD."
            )
        }
    }

    buildTypes {
        release {
            isMinifyEnabled = false
            isShrinkResources = false
            signingConfig = signingConfigs.getByName("release")
        }
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }
    kotlinOptions {
        jvmTarget = "17"
    }
    buildFeatures {
        buildConfig = true
    }
    testOptions {
        unitTests.isReturnDefaultValues = true
    }

}

tasks.withType<Test>().configureEach {
    if (project.findProperty("includeNetworkTests") == "true") {
        systemProperty("includeNetworkTests", "true")
    }
}

dependencies {
    implementation("androidx.core:core-ktx:1.13.0")
    implementation("androidx.core:core-splashscreen:1.0.1")
    implementation("androidx.appcompat:appcompat:1.7.1")
    implementation("androidx.activity:activity-ktx:1.9.3")
    implementation("androidx.webkit:webkit:1.12.1")
    implementation("com.squareup.okhttp3:okhttp:4.12.0")
    implementation("org.jetbrains.kotlinx:kotlinx-coroutines-android:1.8.1")

    // 原生播放器（HLS/MP4、AES-128 加密片源、自定义请求头）
    implementation("androidx.media3:media3-exoplayer:1.5.1")
    implementation("androidx.media3:media3-exoplayer-hls:1.5.1")
    implementation("androidx.media3:media3-datasource-okhttp:1.5.1")
    implementation("androidx.media3:media3-ui:1.5.1")

    testImplementation("junit:junit:4.13.2")
    // JVM 单测中用真实实现替换 Android 桩 org.json（避免 "not mocked"）
    testImplementation("org.json:json:20240303")
}
