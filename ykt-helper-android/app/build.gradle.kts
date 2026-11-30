import com.android.build.api.variant.FilterConfiguration.FilterType

plugins {
    id("com.android.application")
}

val verificationApplicationId = providers.gradleProperty("verificationApplicationId")

android {
    namespace = "com.zaytsev.yuketanghelper"
    compileSdk = 36

    defaultConfig {
        applicationId = verificationApplicationId.orElse("com.zaytsev.yuketanghelper").get()
        minSdk = 23
        targetSdk = 36
        versionCode = 14
        versionName = "0.3.8"

        testInstrumentationRunner = "androidx.test.runner.AndroidJUnitRunner"
    }

    buildFeatures {
        buildConfig = true
        viewBinding = true
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }

    testOptions {
        unitTests.isReturnDefaultValues = true
    }
}

androidComponents {
    onVariants { variant ->
        val buildType = android.buildTypes.getByName(checkNotNull(variant.buildType))
        val variantName = if (verificationApplicationId.isPresent) "${variant.name}-verification" else variant.name
        val packageType = if (buildType.signingConfig == null) "$variantName-unsigned" else variantName
        for (output in variant.outputs) {
            val architecture = output.filters.singleOrNull { it.filterType == FilterType.ABI }
                ?.identifier ?: "universal"
            val otherFilters = output.filters.filter { it.filterType != FilterType.ABI }
                .map { it.identifier }
            val target = (listOf(architecture) + otherFilters).joinToString("-")
            output.outputFileName.set(output.versionName.map { version ->
                "Yuketang-Helper-v$version-Android-$target-$packageType.apk"
            })
        }
    }
}

dependencies {
    implementation("androidx.appcompat:appcompat:1.7.1")
    implementation("androidx.activity:activity-ktx:1.11.0")
    implementation("androidx.lifecycle:lifecycle-runtime-ktx:2.9.4")
    implementation("androidx.webkit:webkit:1.14.0")
    implementation("com.google.android.material:material:1.13.0")
    implementation("com.squareup.okhttp3:okhttp:4.12.0")
    implementation("org.jetbrains.kotlinx:kotlinx-coroutines-android:1.10.2")
    testImplementation("org.json:json:20240303")

    testImplementation("junit:junit:4.13.2")
    testImplementation("com.squareup.okhttp3:mockwebserver:4.12.0")
    androidTestImplementation("com.squareup.okhttp3:mockwebserver:4.12.0")
    androidTestImplementation("androidx.test.ext:junit:1.2.1")
    androidTestImplementation("androidx.test.espresso:espresso-core:3.6.1")
}
