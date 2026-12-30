package com.mediate.app

import android.app.NotificationChannel
import android.app.NotificationManager
import android.content.Context
import android.util.Log
import androidx.work.Constraints
import androidx.work.CoroutineWorker
import androidx.work.ExistingWorkPolicy
import androidx.work.NetworkType
import androidx.work.OneTimeWorkRequestBuilder
import androidx.work.WorkManager
import androidx.work.WorkerParameters
import com.google.android.gms.tasks.Tasks
import com.google.firebase.FirebaseApp
import com.google.firebase.messaging.FirebaseMessaging
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import org.json.JSONObject
import java.net.HttpURLConnection
import java.net.URL

/**
 * Tells the server this phone's Firebase address, each time the app opens (it
 * can change). Android itself shows the notifications that arrive, since this
 * app's own window closes as soon as the site opens - so there's no
 * messaging service here. Does nothing in a build without google-services.json.
 */
class PushRegisterWorker(appContext: Context, params: WorkerParameters) :
	CoroutineWorker(appContext, params) {

	override suspend fun doWork(): Result =
		withContext(Dispatchers.IO) {
			val serverUrl = ServerPrefs.getServerUrl(applicationContext) ?: return@withContext Result.success()
			try {
				val token = Tasks.await(FirebaseMessaging.getInstance().token)
				val connection = URL("$serverUrl/api/push/device").openConnection() as HttpURLConnection
				connection.connectTimeout = 10_000
				connection.readTimeout = 10_000
				connection.requestMethod = "POST"
				connection.doOutput = true
				connection.setRequestProperty("Content-Type", "application/json")
				connection.outputStream.use { it.write(JSONObject().put("token", token).toString().toByteArray()) }
				val code = connection.responseCode
				connection.disconnect()
				Log.d(TAG, "registered: HTTP $code")
				if (code in 200..299) Result.success() else retryAFewTimes()
			} catch (e: Exception) {
				Log.e(TAG, "registering failed", e)
				retryAFewTimes()
			}
		}

	private fun retryAFewTimes() = if (runAttemptCount < 5) Result.retry() else Result.failure()

	companion object {
		private const val TAG = "PushRegisterWorker"
		private const val CHANNEL_ID = "rips" // the server names this one in fcm.ts

		fun isAvailable(context: Context) = FirebaseApp.getApps(context).isNotEmpty()

		fun start(context: Context) {
			if (!isAvailable(context)) return
			context.getSystemService(NotificationManager::class.java).createNotificationChannel(
				NotificationChannel(
					CHANNEL_ID,
					context.getString(R.string.channel_rips),
					NotificationManager.IMPORTANCE_DEFAULT
				)
			)
			WorkManager.getInstance(context).enqueueUniqueWork(
				"push_register",
				ExistingWorkPolicy.REPLACE,
				OneTimeWorkRequestBuilder<PushRegisterWorker>()
					.setConstraints(Constraints.Builder().setRequiredNetworkType(NetworkType.CONNECTED).build())
					.build()
			)
		}
	}
}
