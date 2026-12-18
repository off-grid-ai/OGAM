package ai.offgridmobile.directory

import android.net.Uri
import android.provider.DocumentsContract
import android.webkit.MimeTypeMap
import com.facebook.react.bridge.Arguments
import com.facebook.react.bridge.Promise
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.ReactContextBaseJavaModule
import com.facebook.react.bridge.ReactMethod
import java.io.File
import java.time.Instant

class SyncDirectorySourceModule(
    private val context: ReactApplicationContext,
) : ReactContextBaseJavaModule(context) {
    override fun getName(): String = "SyncDirectorySourceModule"

    @ReactMethod
    fun enumerate(grant: String, promise: Promise) {
        try {
            val tree = Uri.parse(grant)
            val rootId = DocumentsContract.getTreeDocumentId(tree)
            val result = Arguments.createArray()
            enumerateChildren(tree, rootId, "", result)
            promise.resolve(result)
        } catch (error: Exception) {
            promise.reject("directory_enumeration_failed", error)
        }
    }

    @ReactMethod
    fun stage(grant: String, sourceId: String, destinationName: String, promise: Promise) {
        try {
            val tree = Uri.parse(grant)
            val document = DocumentsContract.buildDocumentUriUsingTree(tree, sourceId)
            val directory = File(context.filesDir, "shared_files/download").apply { mkdirs() }
            val destination = availableDestination(directory, destinationName)
            context.contentResolver.openInputStream(document).use { input ->
                requireNotNull(input) { "The selected file is no longer available." }
                destination.outputStream().use { output -> input.copyTo(output) }
            }
            promise.resolve(
                Arguments.createMap().apply {
                    putString("filePath", destination.absolutePath)
                    putString("name", destination.name)
                },
            )
        } catch (error: Exception) {
            promise.reject("directory_stage_failed", error)
        }
    }

    /** Writes a text file inside the folder, making it and its subfolders when they are not there. */
    @ReactMethod
    fun writeText(grant: String, path: String, text: String, promise: Promise) {
        try {
            val parts = path.split('/').filter { it.isNotEmpty() }
            require(parts.isNotEmpty() && parts.none { it == "." || it == ".." }) { "That path is not inside the folder." }
            val tree = Uri.parse(grant)
            var parent = DocumentsContract.getTreeDocumentId(tree)
            for (folder in parts.dropLast(1)) {
                parent = childId(tree, parent, folder, isFolder = true)
                    ?: create(tree, parent, DocumentsContract.Document.MIME_TYPE_DIR, folder)
            }
            val existing = childId(tree, parent, parts.last(), isFolder = false)
            val file = existing
                // A generic type: the provider would add its own ending to a name whose type it knows differently.
                ?: create(tree, parent, "application/octet-stream", parts.last())
            val target = DocumentsContract.buildDocumentUriUsingTree(tree, file)
            // "wt" empties the file first, so its old bytes are kept to put back if the write fails.
            val before = existing?.let { context.contentResolver.openInputStream(target)?.use { it.readBytes() } }
            try {
                writeBytes(target, text.toByteArray(Charsets.UTF_8))
            } catch (error: Exception) {
                if (before != null) runCatching { writeBytes(target, before) }
                throw error
            }
            promise.resolve(null)
        } catch (error: Exception) {
            promise.reject("directory_write_failed", error.message ?: "The file could not be written.", error)
        }
    }

    private fun writeBytes(target: Uri, bytes: ByteArray) {
        context.contentResolver.openOutputStream(target, "wt").use { output ->
            requireNotNull(output) { "The folder did not let the file be written." }
            output.write(bytes)
        }
    }

    private fun create(tree: Uri, parentId: String, mimeType: String, name: String): String {
        val parent = DocumentsContract.buildDocumentUriUsingTree(tree, parentId)
        val made = DocumentsContract.createDocument(context.contentResolver, parent, mimeType, name)
        return DocumentsContract.getDocumentId(requireNotNull(made) { "The folder did not let \"$name\" be made." })
    }

    private fun childId(tree: Uri, parentId: String, name: String, isFolder: Boolean): String? {
        val children = DocumentsContract.buildChildDocumentsUriUsingTree(tree, parentId)
        val projection = arrayOf(
            DocumentsContract.Document.COLUMN_DOCUMENT_ID,
            DocumentsContract.Document.COLUMN_DISPLAY_NAME,
            DocumentsContract.Document.COLUMN_MIME_TYPE,
        )
        context.contentResolver.query(children, projection, null, null, null)?.use { cursor ->
            while (cursor.moveToNext()) {
                if (cursor.getString(1) != name) continue
                if ((cursor.getString(2) == DocumentsContract.Document.MIME_TYPE_DIR) == isFolder) return cursor.getString(0)
            }
        }
        return null
    }

    private fun enumerateChildren(
        tree: Uri,
        parentId: String,
        relativeParent: String,
        result: com.facebook.react.bridge.WritableArray,
    ) {
        val children = DocumentsContract.buildChildDocumentsUriUsingTree(tree, parentId)
        val projection = arrayOf(
            DocumentsContract.Document.COLUMN_DOCUMENT_ID,
            DocumentsContract.Document.COLUMN_DISPLAY_NAME,
            DocumentsContract.Document.COLUMN_MIME_TYPE,
            DocumentsContract.Document.COLUMN_SIZE,
            DocumentsContract.Document.COLUMN_LAST_MODIFIED,
        )
        context.contentResolver.query(children, projection, null, null, null)?.use { cursor ->
            while (cursor.moveToNext()) {
                val documentId = cursor.getString(0)
                val name = cursor.getString(1) ?: continue
                val mimeType = cursor.getString(2) ?: "application/octet-stream"
                val relative = if (relativeParent.isEmpty()) name else "$relativeParent/$name"
                if (mimeType == DocumentsContract.Document.MIME_TYPE_DIR) {
                    enumerateChildren(tree, documentId, relative, result)
                    continue
                }
                val fileSize = if (cursor.isNull(3)) 0L else cursor.getLong(3)
                val modifiedAt = if (cursor.isNull(4)) 0L else cursor.getLong(4)
                val resolvedMime = if (mimeType == "application/octet-stream") {
                    MimeTypeMap.getSingleton()
                        .getMimeTypeFromExtension(name.substringAfterLast('.', ""))
                        ?: mimeType
                } else {
                    mimeType
                }
                result.pushMap(
                    Arguments.createMap().apply {
                        putString("sourceId", documentId)
                        putString("name", name)
                        putString("path", relative)
                        putString("mimeType", resolvedMime)
                        putDouble("fileSize", fileSize.toDouble())
                        putString(
                            "createdAt",
                            Instant.ofEpochMilli(modifiedAt.coerceAtLeast(0L)).toString(),
                        )
                        putDouble("modifiedAt", modifiedAt.toDouble())
                    },
                )
            }
        }
    }

    private fun availableDestination(directory: File, requestedName: String): File {
        val safeName = File(requestedName).name
        require(safeName.isNotEmpty()) { "The selected file is no longer available." }
        var destination = File(directory, safeName)
        val extension = destination.extension
        val stem = destination.nameWithoutExtension
        var suffix = 2
        while (destination.exists()) {
            val next = if (extension.isEmpty()) "$stem $suffix" else "$stem $suffix.$extension"
            destination = File(directory, next)
            suffix += 1
        }
        return destination
    }
}
