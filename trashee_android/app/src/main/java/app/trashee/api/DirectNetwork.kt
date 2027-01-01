package app.trashee.api

import android.content.Context
import android.net.ConnectivityManager
import android.net.Network
import android.net.NetworkCapabilities
import android.net.NetworkRequest
import java.io.IOException
import java.net.InetAddress
import java.net.Socket
import javax.net.SocketFactory
import okhttp3.Dns

object DirectNetwork {
    @Volatile
    private var appContext: Context? = null

    @Volatile
    private var physicalNetwork: Network? = null

    @Volatile
    private var callbackActive = false

    fun init(context: Context) {
        val ctx = context.applicationContext
        appContext = ctx
        val cm = ctx.getSystemService(Context.CONNECTIVITY_SERVICE) as? ConnectivityManager ?: return
        synchronized(this) {
            if (callbackActive) return
            physicalNetwork = findPhysicalNetwork(cm)
            val request = NetworkRequest.Builder()
                .removeCapability(NetworkCapabilities.NET_CAPABILITY_NOT_VPN)
                .addCapability(NetworkCapabilities.NET_CAPABILITY_INTERNET)
                .build()
            val registered = runCatching {
                cm.registerNetworkCallback(request, object : ConnectivityManager.NetworkCallback() {
                    override fun onAvailable(network: Network) {
                        physicalNetwork = findPhysicalNetwork(cm)
                    }

                    override fun onLost(network: Network) {
                        physicalNetwork = findPhysicalNetwork(cm)
                    }

                    override fun onCapabilitiesChanged(network: Network, networkCapabilities: NetworkCapabilities) {
                        physicalNetwork = findPhysicalNetwork(cm)
                    }
                })
            }.isSuccess
            callbackActive = registered
        }
    }

    fun isYandexHost(host: String?): Boolean {
        if (host == null) return false
        val h = host.lowercase()
        return h.endsWith(".yandex.net") ||
                h.endsWith(".yandex.ru") ||
                h.endsWith(".yandex.com") ||
                h.endsWith(".yandex.by") ||
                h.endsWith(".yandex.kz") ||
                h.endsWith(".yandex.uz") ||
                h == "yandex.ru" ||
                h == "yandex.net" ||
                h == "ya.ru" ||
                h == "ya.cc"
    }

    /** Returns the underlying physical non-VPN network (Wi-Fi, Cellular) if a VPN is currently active, or null. */
    fun getPhysicalNetwork(): Network? {
        if (callbackActive) return physicalNetwork
        val context = appContext ?: return null
        val cm = context.getSystemService(Context.CONNECTIVITY_SERVICE) as? ConnectivityManager ?: return null
        return findPhysicalNetwork(cm)
    }

    @Suppress("DEPRECATION")
    private fun findPhysicalNetwork(cm: ConnectivityManager): Network? {
        val active = cm.activeNetwork ?: return null
        val activeCaps = cm.getNetworkCapabilities(active) ?: return null

        // If the active network is not a VPN, the default route is already physical/direct.
        if (!activeCaps.hasTransport(NetworkCapabilities.TRANSPORT_VPN)) {
            return null
        }

        // Active network is a VPN. Find the underlying physical network with internet access.
        val all = cm.allNetworks
        // First check for Wi-Fi or Ethernet
        for (net in all) {
            val caps = cm.getNetworkCapabilities(net) ?: continue
            if (!caps.hasTransport(NetworkCapabilities.TRANSPORT_VPN) &&
                caps.hasCapability(NetworkCapabilities.NET_CAPABILITY_INTERNET) &&
                caps.hasCapability(NetworkCapabilities.NET_CAPABILITY_NOT_VPN) &&
                (caps.hasTransport(NetworkCapabilities.TRANSPORT_WIFI) ||
                 caps.hasTransport(NetworkCapabilities.TRANSPORT_ETHERNET))
            ) {
                return net
            }
        }
        // Then check for Cellular
        for (net in all) {
            val caps = cm.getNetworkCapabilities(net) ?: continue
            if (!caps.hasTransport(NetworkCapabilities.TRANSPORT_VPN) &&
                caps.hasCapability(NetworkCapabilities.NET_CAPABILITY_INTERNET) &&
                caps.hasCapability(NetworkCapabilities.NET_CAPABILITY_NOT_VPN) &&
                caps.hasTransport(NetworkCapabilities.TRANSPORT_CELLULAR)
            ) {
                return net
            }
        }
        return null
    }
}

/** SocketFactory that binds created sockets to the physical network to bypass VPN when one is active. */
class DirectSocketFactory : SocketFactory() {
    override fun createSocket(): Socket {
        val net = DirectNetwork.getPhysicalNetwork()
        if (net != null) {
            try {
                val s = net.socketFactory.createSocket()
                try {
                    net.bindSocket(s)
                } catch (_: Exception) {}
                return s
            } catch (_: Exception) {}
        }
        return SocketFactory.getDefault().createSocket()
    }

    override fun createSocket(host: String?, port: Int): Socket {
        val net = DirectNetwork.getPhysicalNetwork()
        if (net != null) {
            try {
                return net.socketFactory.createSocket(host, port)
            } catch (_: Exception) {}
        }
        return SocketFactory.getDefault().createSocket(host, port)
    }

    override fun createSocket(host: String?, port: Int, localHost: InetAddress?, localPort: Int): Socket {
        val net = DirectNetwork.getPhysicalNetwork()
        if (net != null) {
            try {
                return net.socketFactory.createSocket(host, port, localHost, localPort)
            } catch (_: Exception) {}
        }
        return SocketFactory.getDefault().createSocket(host, port, localHost, localPort)
    }

    override fun createSocket(host: InetAddress?, port: Int): Socket {
        val net = DirectNetwork.getPhysicalNetwork()
        if (net != null) {
            try {
                return net.socketFactory.createSocket(host, port)
            } catch (_: Exception) {}
        }
        return SocketFactory.getDefault().createSocket(host, port)
    }

    override fun createSocket(address: InetAddress?, port: Int, localAddress: InetAddress?, localPort: Int): Socket {
        val net = DirectNetwork.getPhysicalNetwork()
        if (net != null) {
            try {
                return net.socketFactory.createSocket(address, port, localAddress, localPort)
            } catch (_: Exception) {}
        }
        return SocketFactory.getDefault().createSocket(address, port, localAddress, localPort)
    }
}

/** DNS resolver that uses the physical network directly when VPN is active. */
val directDns = Dns { hostname ->
    val net = DirectNetwork.getPhysicalNetwork()
    if (net != null) {
        try {
            val addresses = net.getAllByName(hostname).toList()
            if (addresses.isNotEmpty()) return@Dns addresses
        } catch (_: Exception) {}
    }
    Dns.SYSTEM.lookup(hostname)
}
